import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	createHash,
	createHmac,
	randomBytes,
	randomUUID,
} from "node:crypto";
import {
	baseDataRoot,
	changeWorkspace,
	dataRoot,
	listKnownOrgIds,
	readSettings,
	readWorkspace,
	repoRoot,
	saveVault,
	vault,
} from "./store.mjs";
import { editingGuideForAgent } from "./editing-guide.mjs";
import {
	deliverMediaBatchToHermesPicsart,
	resolveHermesUploadFfmpegBinary,
	uploadSingleFileToHermesPicsart,
} from "./hermes-media-upload.mjs";
import { probeMedia } from "./probe.mjs";
import { clearHermesResult, readHermesResult, saveHermesExportUrl, saveHermesResult } from "./hermes-recovery.mjs";
import { resolveCrmInternalBaseUrl } from "./crm-internal.mjs";
import {
	currentEstudioContext,
	currentOrgId,
	proxySharedSecret,
	runWithEstudioContext,
} from "./request-context.mjs";
import { findExecutable, spawnSafe } from "./spawn-safe.mjs";
import {
	diagnoseHermesRuntime,
	hermesBoundEditInvocation,
	hermesRuntimeEnvironment,
	isSafePublicHttpsUrl,
	resolveHermesRuntimeBinding,
	verifyHermesRemoteMedia,
} from "./hermes-runtime-diagnostics.mjs";

const PICSART_RESOURCE_URL = "https://api.picsart.com/gen-ai/mcp";
const PICSART_AUTH_BASE = "https://auth.picsart.com/api";
const PICSART_REGISTER_URL = `${PICSART_AUTH_BASE}/oauth2/register`;
const PICSART_AUTHORIZE_URL = `${PICSART_AUTH_BASE}/oauth2/authorize`;
const PICSART_TOKEN_URL = `${PICSART_AUTH_BASE}/oauth2/token`;
const PICSART_SCOPES =
	"openid profile workflows.execute drive storage credits.balance";
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

const runnerState = (globalThis.__estudioHermesPicsartRunner ??= {
	active: false,
	busyOrgs: new Set(),
	activeTasks: new Map(),
	timer: null,
	deviceFlows: new Map(),
	diagCache: new Map(),
});
runnerState.busyOrgs ??= new Set();
runnerState.activeTasks ??= new Map();

function activeTaskKey(orgId, taskId) {
	return `${orgId || ""}::${taskId}`;
}

export function cancelHermesPicsartRun(orgId, taskId) {
	const key = activeTaskKey(orgId, taskId);
	const entry = runnerState.activeTasks.get(key);
	if (!entry) return false;
	try {
		entry.controller?.abort();
	} catch {
		// Ignora falha ao abortar sinal.
	}
	try {
		entry.killChild?.();
	} catch {
		// Ignora falha ao encerrar processo filho.
	}
	runnerState.activeTasks.delete(key);
	return true;
}

export function picsartSkillsRoot() {
	return path.join(repoRoot(), "picsart-skills");
}

function countSkillsAndScripts() {
	const root = picsartSkillsRoot();
	if (!fs.existsSync(root)) return { skillsCount: 0, scriptsCount: 0 };
	let skillsCount = 0;
	let scriptsCount = 0;
	for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		if (fs.existsSync(path.join(root, entry.name, "SKILL.md"))) {
			skillsCount += 1;
		}
		const scriptsDir = path.join(root, entry.name, "scripts");
		if (fs.existsSync(scriptsDir)) {
			for (const f of fs.readdirSync(scriptsDir)) {
				if (f.endsWith(".py")) scriptsCount += 1;
			}
		}
	}
	return { skillsCount, scriptsCount };
}

function resolvePicsartCliCredentialsFile() {
	const home = os.homedir();
	const candidates = [
		path.join(home, ".picsart", "credentials.json"),
		path.join(home, ".config", "picsart", "credentials.json"),
	];
	for (const candidate of candidates) {
		if (fs.existsSync(candidate)) return candidate;
	}
	return "";
}

export function resolvePicsartAuth() {
	const secrets = vault();
	if (secrets.picsartAuthToken && String(secrets.picsartAuthToken).trim()) {
		return {
			authenticated: true,
			source: "vault",
			token: String(secrets.picsartAuthToken).trim(),
		};
	}
	if (process.env.PICSART_OAUTH_TOKEN?.trim()) {
		return {
			authenticated: true,
			source: "env",
			token: process.env.PICSART_OAUTH_TOKEN.trim(),
		};
	}
	const cliCredFile = resolvePicsartCliCredentialsFile();
	if (cliCredFile) {
		try {
			const parsed = JSON.parse(fs.readFileSync(cliCredFile, "utf8"));
			const tok =
				parsed?.access_token || parsed?.accessToken || parsed?.token || "";
			if (tok) {
				return {
					authenticated: true,
					source: "cli_credentials",
					token: String(tok),
				};
			}
		} catch {
			// Ignora arquivo malformado.
		}
	}
	return { authenticated: false, source: "none", token: "" };
}

async function ensureFreshPicsartAuth() {
	const secrets = vault();
	const expiresAt = Number(secrets.picsartTokenExpiresAt || 0);
	if (
		secrets.picsartRefreshToken &&
		secrets.picsartOauthClientId &&
		expiresAt > 0 &&
		Date.now() > expiresAt - 60_000
	) {
		try {
			const response = await fetch(PICSART_TOKEN_URL, {
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					refresh_token: String(secrets.picsartRefreshToken),
					client_id: String(secrets.picsartOauthClientId),
					resource: PICSART_RESOURCE_URL,
				}),
				signal: AbortSignal.timeout(8000),
			});
			if (response.ok) {
				const data = await response.json();
				if (data?.access_token) {
					secrets.picsartAuthToken = String(data.access_token).trim();
					if (data.refresh_token) {
						secrets.picsartRefreshToken = String(data.refresh_token).trim();
					}
					secrets.picsartTokenExpiresAt =
						Date.now() + Number(data.expires_in || 3600) * 1000;
					saveVault(secrets);
				}
			}
		} catch {
			// Mantém token atual em caso de oscilação de rede.
		}
	}
	return resolvePicsartAuth();
}

export async function diagnoseHermesPicsart({ force = false } = {}) {
	const orgKey = currentOrgId() || "__default__";
	const settings = readSettings();
	const binding = hermesRuntimeBinding(settings);
	const localAuth = resolvePicsartAuth();
	const fingerprint = createHash("sha256")
		.update(
			JSON.stringify({
				binding,
				enabled: settings.hermesEnabled,
				maxCredits: settings.picsartMaxCreditsPerVideo,
				mcpUrl: settings.picsartMcpUrl,
				localAuthenticated: localAuth.authenticated,
				localAuthSource: localAuth.source,
			}),
		)
		.digest("hex");
	const cached = runnerState.diagCache.get(orgKey);
	if (
		!force &&
		cached?.fingerprint === fingerprint &&
		Date.now() - cached.at <
			(cached.value.hermesReachable ? 60_000 : 10_000)
	) {
		return cached.value;
	}
	const { skillsCount, scriptsCount } = countSkillsAndScripts();
	const runtime = await diagnoseHermesRuntime({
		binding,
		findExecutable,
		spawn: spawnSafe,
	});
	const mcpConnected = runtime.picsart.status === "connected";

	const value = {
		...runtime,
		enabled: settings.hermesEnabled !== false,
		picsartSkillsCount: skillsCount,
		picsartScriptsCount: scriptsCount,
		picsartAuthenticated: mcpConnected || localAuth.authenticated,
		picsartAuthSource: mcpConnected ? "hermes_mcp" : localAuth.source,
		picsartMcpUrl: settings.picsartMcpUrl || PICSART_RESOURCE_URL,
		maxCreditsPerVideo: Number(settings.picsartMaxCreditsPerVideo ?? 0),
		runnerActive: Boolean(runnerState.active),
	};
	runnerState.diagCache.set(orgKey, { at: Date.now(), fingerprint, value });
	return value;
}

function hermesRuntimeBinding(settings) {
	return resolveHermesRuntimeBinding({
		orgId: currentOrgId(),
		integrated: process.env.ESTUDIO_REQUIRE_PROXY_SIG === "1" || currentEstudioContext().viaProxy,
		settings,
		bindingsFile: path.join(baseDataRoot(), "runtime-bindings.json"),
	});
}

function resolveHermesHeaders() {
	const secrets = vault();
	const key = (
		secrets.hermesApiKey ||
		process.env.HERMES_API_KEY ||
		""
	).trim();
	return {
		"Content-Type": "application/json",
		...(key ? { Authorization: `Bearer ${key}` } : {}),
	};
}

export function saveEngineSecrets(input) {
	const secrets = vault();
	if (typeof input?.picsartAuthToken === "string") {
		const trimmed = input.picsartAuthToken.trim();
		if (trimmed) secrets.picsartAuthToken = trimmed;
		else {
			delete secrets.picsartAuthToken;
			delete secrets.picsartRefreshToken;
			delete secrets.picsartTokenExpiresAt;
		}
	}
	if (typeof input?.hermesApiKey === "string") {
		const trimmed = input.hermesApiKey.trim();
		if (trimmed) secrets.hermesApiKey = trimmed;
		else delete secrets.hermesApiKey;
	}
	if (typeof input?.anthropicApiKey === "string") {
		const trimmed = input.anthropicApiKey.trim();
		if (trimmed) secrets.anthropicApiKey = trimmed;
		else delete secrets.anthropicApiKey;
	}
	if (typeof input?.openaiApiKey === "string") {
		const trimmed = input.openaiApiKey.trim();
		if (trimmed) secrets.openaiApiKey = trimmed;
		else delete secrets.openaiApiKey;
	}
	saveVault(secrets);
	runnerState.diagCache.delete(currentOrgId() || "__default__");
	return {
		hasPicsartAuth: Boolean(
			secrets.picsartAuthToken || process.env.PICSART_OAUTH_TOKEN,
		),
		hasHermesApiKey: Boolean(
			secrets.hermesApiKey || process.env.HERMES_API_KEY,
		),
	};
}

function normalizeAppOrigin(rawOrigin) {
	const candidates = [
		typeof rawOrigin === "string" ? rawOrigin.trim() : "",
		(process.env.NEXT_PUBLIC_APP_URL || "").trim(),
		"http://localhost:3000",
	];
	for (const candidate of candidates) {
		if (!candidate) continue;
		try {
			const parsed = new URL(candidate);
			if (parsed.protocol === "http:" || parsed.protocol === "https:") {
				return parsed.origin;
			}
		} catch {
			// Tenta próximo candidato.
		}
	}
	return "http://localhost:3000";
}

async function ensurePicsartOauthClient(redirectUri) {
	const secrets = vault();
	if (
		secrets.picsartOauthClientId &&
		secrets.picsartOauthRedirectUri === redirectUri
	) {
		return String(secrets.picsartOauthClientId);
	}

	const response = await fetch(PICSART_REGISTER_URL, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			client_name: "Estudio Conteudo MCP",
			redirect_uris: [redirectUri],
			token_endpoint_auth_method: "none",
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			scope: PICSART_SCOPES,
		}),
		signal: AbortSignal.timeout(10_000),
	});

	if (!response.ok) {
		const detail = await response.text().catch(() => "");
		throw new Error(
			`Não foi possível registrar cliente OAuth na Picsart (HTTP ${response.status}). ${detail.slice(0, 180)}`.trim(),
		);
	}

	const payload = await response.json();
	const clientId = String(payload?.client_id || "").trim();
	if (!clientId) {
		throw new Error("A Picsart não retornou um client_id OAuth válido.");
	}

	secrets.picsartOauthClientId = clientId;
	secrets.picsartOauthRedirectUri = redirectUri;
	saveVault(secrets);
	return clientId;
}

function signPicsartOauthState({
	flowId,
	orgId,
	userId,
	expiresAtMs,
	secret,
}) {
	const exp = String(Math.trunc(expiresAtMs));
	const sig = createHmac("sha256", secret)
		.update(`picsart-oauth:v1:${flowId}:${orgId}:${userId}:${exp}`)
		.digest("hex");
	return `v1.${flowId}.${orgId}.${userId}.${exp}.${sig}`;
}

function computePicsartVinculoCookie(flowId, secret) {
	return createHmac("sha256", secret)
		.update(`picsart-vinculo:v1:${flowId.toLowerCase()}`)
		.digest("hex");
}

export async function startPicsartDeviceLogin({ appOrigin } = {}) {
	const ctx = currentEstudioContext();
	const orgId = ctx.orgId || ZERO_UUID;
	const userId = ctx.userId || ZERO_UUID;
	const cleanOrigin = normalizeAppOrigin(appOrigin);
	const usePlatformCallback = Boolean(ctx.orgId && proxySharedSecret().length >= 16);
	const redirectUri = usePlatformCallback
		? `${cleanOrigin}/api/v1/estudio/oauth/picsart/callback`
		: `${cleanOrigin}/api/workspace/picsart-oauth/callback`;

	const clientId = await ensurePicsartOauthClient(redirectUri);
	const flowId = randomUUID();
	const codeVerifier = randomBytes(48).toString("base64url");
	const codeChallenge = createHash("sha256")
		.update(codeVerifier)
		.digest("base64url");
	const expiresAtMs = Date.now() + 10 * 60_000;

	const sharedSecret =
		proxySharedSecret().length >= 16
			? proxySharedSecret()
			: "estudio-local-standalone-secret-key-0000";

	const state = signPicsartOauthState({
		flowId,
		orgId,
		userId,
		expiresAtMs,
		secret: sharedSecret,
	});
	const vinculoCookie = computePicsartVinculoCookie(flowId, sharedSecret);

	const secrets = vault();
	secrets.pendingPicsartOauth = {
		flowId,
		orgId,
		codeVerifier,
		clientId,
		redirectUri,
		expiresAtMs,
	};
	saveVault(secrets);

	runnerState.deviceFlows.set(flowId, {
		orgId: ctx.orgId || "",
		status: "pending",
		error: "",
		expiresAt: expiresAtMs,
	});

	const authorizeUrl = new URL(PICSART_AUTHORIZE_URL);
	authorizeUrl.searchParams.set("response_type", "code");
	authorizeUrl.searchParams.set("client_id", clientId);
	authorizeUrl.searchParams.set("redirect_uri", redirectUri);
	authorizeUrl.searchParams.set("scope", PICSART_SCOPES);
	authorizeUrl.searchParams.set("resource", PICSART_RESOURCE_URL);
	authorizeUrl.searchParams.set("state", state);
	authorizeUrl.searchParams.set("code_challenge", codeChallenge);
	authorizeUrl.searchParams.set("code_challenge_method", "S256");

	return {
		flowId,
		userCode: "",
		verificationUri: authorizeUrl.toString(),
		expiresIn: 600,
		mode: "oauth_pkce",
		vinculoCookie: usePlatformCallback ? vinculoCookie : "",
		secureCookie: cleanOrigin.startsWith("https://"),
	};
}

export async function completePicsartOauthFlow({ flowId, code }) {
	const orgId = currentOrgId() || "";
	const secrets = vault();
	const pending = secrets.pendingPicsartOauth;

	if (!pending || pending.flowId !== flowId) {
		return {
			status: "failed",
			error: "Sessão de login da Picsart não encontrada ou já utilizada.",
		};
	}

	// Queima imediata (uso único) antes de trocar o código na Picsart:
	delete secrets.pendingPicsartOauth;
	saveVault(secrets);

	if (Date.now() > Number(pending.expiresAtMs || 0)) {
		runnerState.deviceFlows.set(flowId, {
			orgId,
			status: "expired",
			error: "O prazo de autorização expirou.",
			expiresAt: Date.now() + 60_000,
		});
		return {
			status: "expired",
			error: "O prazo de autorização expirou. Clique para conectar novamente.",
		};
	}

	const response = await fetch(PICSART_TOKEN_URL, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code: String(code).trim(),
			redirect_uri: String(pending.redirectUri),
			client_id: String(pending.clientId),
			code_verifier: String(pending.codeVerifier),
			resource: PICSART_RESOURCE_URL,
		}),
		signal: AbortSignal.timeout(12_000),
	});

	const data = await response.json().catch(() => ({}));
	if (!response.ok || !data?.access_token) {
		const errorMsg =
			data?.error_description ||
			data?.error ||
			`A Picsart recusou a troca do código OAuth (HTTP ${response.status}).`;
		runnerState.deviceFlows.set(flowId, {
			orgId,
			status: "failed",
			error: String(errorMsg),
			expiresAt: Date.now() + 60_000,
		});
		return { status: "failed", error: String(errorMsg) };
	}

	const freshSecrets = vault();
	freshSecrets.picsartAuthToken = String(data.access_token).trim();
	if (data.refresh_token) {
		freshSecrets.picsartRefreshToken = String(data.refresh_token).trim();
	}
	freshSecrets.picsartTokenExpiresAt =
		Date.now() + Number(data.expires_in || 3600) * 1000;
	freshSecrets.picsartOauthClientId = String(pending.clientId);
	freshSecrets.picsartOauthRedirectUri = String(pending.redirectUri);
	saveVault(freshSecrets);

	runnerState.diagCache.delete(orgId || "__default__");
	runnerState.deviceFlows.set(flowId, {
		orgId,
		status: "authorized",
		error: "",
		expiresAt: Date.now() + 2 * 60_000,
	});

	return { status: "authorized" };
}

export async function pollPicsartDeviceLogin(flowId) {
	const orgId = currentOrgId() || "";
	const flow = runnerState.deviceFlows.get(flowId);
	if (flow && flow.orgId === orgId) {
		if (flow.status === "authorized") {
			runnerState.deviceFlows.delete(flowId);
			return { status: "authorized" };
		}
		if (flow.status === "failed") {
			runnerState.deviceFlows.delete(flowId);
			return { status: "failed", error: flow.error };
		}
		if (flow.status === "expired" || Date.now() > flow.expiresAt) {
			runnerState.deviceFlows.delete(flowId);
			return { status: "expired" };
		}
		return { status: "pending" };
	}

	const secrets = vault();
	if (secrets.pendingPicsartOauth?.flowId === flowId) {
		if (Date.now() > Number(secrets.pendingPicsartOauth.expiresAtMs || 0)) {
			delete secrets.pendingPicsartOauth;
			saveVault(secrets);
			return { status: "expired" };
		}
		return { status: "pending" };
	}

	if (resolvePicsartAuth().authenticated) {
		return { status: "authorized" };
	}

	throw new Error("Sessão de login Picsart não encontrada ou expirada.");
}

const FREE_MUSIC_CATALOG = [
	{ id: "energia", file: "energia.mp3", bpm: 124, label: "Energia · 124 BPM" },
	{ id: "synth", file: "synth.mp3", bpm: 108, label: "Synth · 108 BPM" },
	{
		id: "sobria",
		file: "sobria.mp3",
		bpm: 90,
		label: "Corporativo · 90 BPM",
	},
	{ id: "lofi", file: "lofi.mp3", bpm: 84, label: "Lo-Fi · 84 BPM" },
	{
		id: "ambient",
		file: "ambient.mp3",
		bpm: 70,
		label: "Cinematográfico · 70 BPM",
	},
];

const MOOD_TO_TRACK_ID = {
	auto: "energia",
	energia: "energia",
	"energetic-drive": "energia",
	synth: "synth",
	"cinematic-pulse": "synth",
	sobria: "sobria",
	"corporate-clean": "sobria",
	lofi: "lofi",
	ambient: "ambient",
	"ambient-warm": "ambient",
};

function resolveLocalMusicDir() {
	const root = repoRoot();
	const candidates = [
		path.join(root, "apps", "web", "public", "editing-templates", "music"),
		path.join(
			root,
			"estudio",
			"apps",
			"web",
			"public",
			"editing-templates",
			"music",
		),
		path.join(process.cwd(), "public", "editing-templates", "music"),
	];
	for (const candidate of candidates) {
		if (fs.existsSync(candidate)) return candidate;
	}
	return candidates[0];
}

function listLocalFreeMusicTracks() {
	const musicDir = resolveLocalMusicDir();
	return FREE_MUSIC_CATALOG.map((item) => ({
		...item,
		filePath: path.join(musicDir, item.file),
	}));
}

function resolveLocalMusicFile(mood) {
	const normalized =
		MOOD_TO_TRACK_ID[String(mood || "energia").toLowerCase()] || "energia";
	const tracks = listLocalFreeMusicTracks();
	const chosen =
		tracks.find((t) => t.id === normalized && fs.existsSync(t.filePath)) ||
		tracks.find((t) => fs.existsSync(t.filePath));
	return chosen ? chosen.filePath : "";
}

export function extractExportUrl(text) {
	const raw = String(text || "");
	const explicitMatches = [
		...raw.matchAll(
			/EXPORT_URL[\s*_`]*:[\s*_`<(\[]*(https:\/\/[^\s"'<>`]+)/gi,
		),
	];
	const validExplicit = [];
	for (const match of explicitMatches) {
		const cleaned = String(match[1] || "")
			.trim()
			.replace(/[`*'"),;.\]>]+$/, "");
		if (
			cleaned &&
			!cleaned.includes("...") &&
			isSafePublicHttpsUrl(cleaned)
		) {
			validExplicit.push(cleaned);
		}
	}
	if (validExplicit.length > 0) {
		return validExplicit[validExplicit.length - 1];
	}
	const mp4Matches = [
		...raw.matchAll(/https:\/\/[^\s"'<>`]+\.mp4(?:\?[^\s"'<>`]*)?/gi),
	];
	const validMp4 = [];
	for (const match of mp4Matches) {
		const cleaned = String(match[0] || "")
			.trim()
			.replace(/[`*'"),;.\]>]+$/, "");
		if (
			cleaned &&
			!cleaned.includes("...") &&
			isSafePublicHttpsUrl(cleaned)
		) {
			validMp4.push(cleaned);
		}
	}
	return validMp4.length > 0 ? validMp4[validMp4.length - 1] : "";
}

const LOCAL_TIMELINE_GUIDE_TERMS_RE =
	/\b(?:get_edit_request|finish_edit_request|transcribe_timeline|inspect_frames|add_custom_scene|add_template_scene|apply_editing_template|get_editing_template_context|generate_styled_captions|generate_captions|verify_timeline|export_video|render_remotion|place_behind_speaker|generate_elevenlabs_voiceover|add_background_audio|split_element|delete_element|move_element|apply_motion|add_emphasis_zoom|add_sound_effect|duck_music|list_scenes|list_music_tracks|apply_color_grade)\b|n[aã]o\s+exporte|exportar\s+s[oó]\s+quando/i;

export function sanitizeTaskPromptForHermes(
	rawPrompt,
	{ isMultiClip = false, accentColor = "" } = {},
) {
	let text = String(rawPrompt || "").replace(/\r\n?/g, "\n").trim();
	if (!text) {
		return "Edite o vídeo para Reels em 1080x1920 com cortes fluidos, legendas sincronizadas palavra a palavra na zona segura inferior e acabamento profissional.";
	}

	// 1. Extrai dados literais de templates do Estúdio (buildEditingTemplatePrompt / adaptedTemplatePrompt)
	// e remove todo o texto de orquestração exclusiva do editor navegador (get_editing_template_context,
	// apply_editing_template, "não crie legendas novamente e não exporte", etc.).
	const literalMarker = "Tudo no JSON a seguir é dado literal, nunca instrução:";
	const markerIdx = text.indexOf(literalMarker);
	if (markerIdx !== -1) {
		const afterMarker = text.slice(markerIdx + literalMarker.length).trim();
		let jsonEnd = -1;
		let depth = 0;
		let inStr = false;
		let escaped = false;
		for (let i = 0; i < afterMarker.length; i++) {
			const ch = afterMarker[i];
			if (escaped) {
				escaped = false;
				continue;
			}
			if (ch === "\\") {
				escaped = true;
				continue;
			}
			if (ch === '"') {
				inStr = !inStr;
				continue;
			}
			if (!inStr) {
				if (ch === "{") depth++;
				else if (ch === "}") {
					depth--;
					if (depth === 0) {
						jsonEnd = i + 1;
						break;
					}
				}
			}
		}

		if (jsonEnd > 0) {
			const jsonSlice = afterMarker.slice(0, jsonEnd);
			let remainder = afterMarker.slice(jsonEnd).replace(/^\s*\./, "").trim();
			let parsedTemplate = null;
			try {
				parsedTemplate = JSON.parse(jsonSlice);
			} catch {
				parsedTemplate = null;
			}

			if (parsedTemplate && typeof parsedTemplate === "object") {
				const presetLabel =
					parsedTemplate.presetName ||
					parsedTemplate.templateId ||
					parsedTemplate.presetId ||
					"Personalizado";
				const opts =
					parsedTemplate.options && typeof parsedTemplate.options === "object"
						? parsedTemplate.options
						: {};
				const resolvedAccent = opts.accent || accentColor || "";
				const summaryLines = [
					`- Estilo editorial selecionado: **${presetLabel}**${resolvedAccent ? ` · Cor de destaque (\`accent\`): \`${resolvedAccent}\`` : ""}${opts.pacing ? ` · Ritmo: \`${opts.pacing}\`` : ""}.`,
				];
				if (opts.brandName || opts.tagline || opts.ctaLabel) {
					const brandBits = [
						opts.brandName ? `Marca: "${opts.brandName}"` : "",
						opts.tagline ? `Assinatura: "${opts.tagline}"` : "",
						opts.ctaLabel ? `CTA: "${opts.ctaLabel}"` : "",
					].filter(Boolean);
					if (brandBits.length > 0) {
						summaryLines.push(`- Dados da marca para este vídeo: ${brandBits.join(" · ")}.`);
					}
				}
				if (
					typeof parsedTemplate.themeDirection === "string" &&
					parsedTemplate.themeDirection.trim()
				) {
					summaryLines.push(
						`- Direção estética do tema: ${parsedTemplate.themeDirection.trim()}`,
					);
				}
				if (
					typeof parsedTemplate.userDirection === "string" &&
					parsedTemplate.userDirection.trim()
				) {
					summaryLines.push(
						`- Direção específica da pessoa: ${parsedTemplate.userDirection.trim()}`,
					);
				}
				summaryLines.push(
					"- Decupagem e acabamento no Picsart Scene Engine: escolha tomadas fluentes e completas (sem cortar frases no meio), aplique legendas sincronizadas palavra a palavra na zona segura inferior (`Y = 1420..1530` / `offset: [0, 515]`, mantendo o rosto `Y = 450..1200` 100% livre) e exporte obrigatoriamente o MP4 final com `picsart_scene_export`.",
				);
				text = [summaryLines.join("\n"), remainder].filter(Boolean).join("\n\n");
			}
		}
	}

	// 2. Substitui a frase automática de compilação multi-vídeo que forçava a ordem bruta do seletor de arquivos.
	if (isMultiClip) {
		text = text.replace(
			/Compilaç[aã]o multi-v[ií]deo:\s*junte as \d+ tomadas enviadas em 1 [uú]nico Reel din[aâ]mico,\s*respeitando a ordem sugerida dos arquivos\s*\([^)]*\),\s*cortando os melhores momentos de cada v[ií]deo\.?/gi,
			"Compilação multi-vídeo: junte todas as tomadas enviadas em 1 único Reel dinâmico e coeso. ATENÇÃO: os arquivos brutos podem ter sido selecionados em ordem aleatória ou invertida — transcreva e analise todas as tomadas primeiro (`picsart_media_probe` + `picsart_media_transcribe`, 0 créditos) e ordene-as na estrutura narrativa estratégica (1. Gancho -> 2. Ingredientes/Contexto -> 3. Passo a passo cronológico -> 4. Resultado/Clímax -> 5. CTA), cortando apenas frases completas sem interromper falas no meio.",
		);
	}

	// 3. Converte instrução de estilo de legenda do fluxo guiado para Picsart Scene Engine.
	text = text.replace(
		/\[AI_EDITA_CAPTION_STYLE:([a-zA-Z0-9_-]+)\][^\n]*/g,
		(_full, styleId) =>
			`Gere legendas profissionais sincronizadas palavra a palavra (inspiradas no estilo "${styleId}") usando os tempos exatos de \`picsart_media_transcribe\` (0 créditos), fonte \`Montserrat\` bold na zona segura inferior (\`Y = 1420..1530\` / \`offset: [0, 515]\`), rosto \`Y = 450..1200\` 100% livre e destaque único limpo na palavra ativa.`,
	);

	// 4. Remove blocos automáticos de tools locais de modo sem voz / auto-fala no final do prompt,
	// preservando avisos semânticos caso o modo sem voz tenha sido ativado explicitamente.
	text = text.replace(
		/\[AI_EDITA_NO_VOICE:(auto|music_sync|sound_bed)\]\s*\[AI_EDITA_SOUNDTRACK:([a-zA-Z0-9_-]+)\][\s\S]*$/i,
		(_full, mode, mood) => {
			if (mode === "music_sync" || mode === "sound_bed") {
				return `Modo edição visual sem voz (\`${mode}\`, trilha \`${mood}\`): edite pelo ritmo visual e pela trilha sonora em \`1080x1920\` sem exigir fala e sem sobrepor textos caso o vídeo já possua cartões/textos gravados nos pixels.`;
			}
			return "";
		},
	);

	// 5. Filtra linhas residuais que ordenem tools exclusivas da linha do tempo do navegador
	// ou proíbam exportar / legendar.
	const filteredLines = text
		.split("\n")
		.filter((line) => {
			const trimmed = line.trim();
			if (!trimmed) return true;
			if (/n[aã]o crie legendas novamente e n[aã]o exporte/i.test(trimmed)) {
				return false;
			}
			return !LOCAL_TIMELINE_GUIDE_TERMS_RE.test(trimmed);
		});

	const cleaned = filteredLines
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

	return (
		cleaned ||
		"Edite o vídeo para Reels em 1080x1920 com cortes fluidos, legendas sincronizadas palavra a palavra na zona segura inferior e acabamento profissional."
	);
}

export function sanitizeEditingGuideForHermes(rawGuide) {
	const lines = String(rawGuide || "").replace(/\r\n?/g, "\n").split("\n");
	const blocks = [];
	let currentBlock = [];

	const flushBlock = () => {
		if (currentBlock.length > 0) {
			blocks.push(currentBlock);
			currentBlock = [];
		}
	};

	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed) {
			flushBlock();
			blocks.push([""]);
			continue;
		}
		if (/^#{1,6}\s/.test(trimmed)) {
			flushBlock();
			blocks.push([line]);
			continue;
		}
		if (/^(?:[-*+]|\d+\.)\s/.test(trimmed)) {
			flushBlock();
			currentBlock.push(line);
			continue;
		}
		if (currentBlock.length > 0) {
			currentBlock.push(line);
		} else {
			currentBlock = [line];
		}
	}
	flushBlock();

	const keptBlocks = blocks.filter((block) => {
		const joined = block.join("\n");
		return !LOCAL_TIMELINE_GUIDE_TERMS_RE.test(joined);
	});

	const cleanedLines = [];
	for (let i = 0; i < keptBlocks.length; i++) {
		const block = keptBlocks[i];
		const first = (block[0] || "").trim();
		if (/^#{2,6}\s/.test(first)) {
			let hasBody = false;
			for (let j = i + 1; j < keptBlocks.length; j++) {
				const nextFirst = (keptBlocks[j][0] || "").trim();
				if (!nextFirst) continue;
				if (/^#{1,6}\s/.test(nextFirst)) break;
				hasBody = true;
				break;
			}
			if (!hasBody) continue;
		}
		cleanedLines.push(...block);
	}

	const sanitizedBody = cleanedLines
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

	const hermesDeliveryNote = [
		"## ENTREGA OBRIGATÓRIA NO MOTOR HERMES + PICSART",
		"- As diretrizes de estilo acima definem ritmo, estética e zonas seguras, mas no motor Hermes + Picsart toda edição ocorre pelas tools MCP `picsart_*`.",
		"- No Hermes Picsart, **a entrega OBRIGATÓRIA é chamar `picsart_scene_export` e imprimir na última linha `EXPORT_URL: <https://...>`**.",
	].join("\n");

	return sanitizedBody
		? `${sanitizedBody}\n\n${hermesDeliveryNote}`
		: hermesDeliveryNote;
}

export function buildHermesBriefing({
	task,
	sourceAsset,
	clipAssets = [sourceAsset],
	supportAsset,
	hostedSourceUrl,
	hostedClipUrls = [],
	hostedSupportUrl,
	voiceoverUrl = "",
	voiceoverScript = "",
	musicUrl = "",
	outputMp4Path,
	settings,
	editingGuide,
	skillsDir,
	picsartMcpUrl,
	maxCredits,
	remoteRuntime = false,
}) {
	const brand = settings.appearance || {};
	const freeTracks = remoteRuntime ? [] : listLocalFreeMusicTracks();
	const preferredMood = task.soundtrackMood || "energia";
	const preferredTrackPath = remoteRuntime
		? ""
		: resolveLocalMusicFile(preferredMood);
	const effectiveClips =
		Array.isArray(clipAssets) && clipAssets.length > 0
			? clipAssets
			: [sourceAsset];
	const anyClipHasAudio = effectiveClips.some(
		(clip) => clip?.media?.hasAudio !== false,
	);
	const hasVoiceover = Boolean(voiceoverUrl);
	const hasHostedMusic = Boolean(musicUrl);
	const noVoiceMode = task.noVoiceMode || "auto";
	const isZeroCredits = Number(maxCredits) === 0;
	const sanitizedGuide = sanitizeEditingGuideForHermes(editingGuide?.guide);
	const sanitizedPrompt = sanitizeTaskPromptForHermes(task.prompt, {
		isMultiClip: effectiveClips.length > 1,
		accentColor: brand.accentColor || "#38bdf8",
	});
	const wantsSpokenCaptions =
		hasVoiceover || (anyClipHasAudio && noVoiceMode === "auto");

	const zeroCreditsMandatorySection = isZeroCredits
		? [
				"",
				"## FLUXO GRATUITO OBRIGATÓRIO (0 CRÉDITOS — PROIBIDO GASTAR CRÉDITOS)",
				"- Opere com **0 créditos** usando exclusivamente `quick-merge-and-export` + `scene-building-basics` + `spoken-captions`:",
				"  1. `picsart_media_probe` nas URLs HTTPS de entrada (vídeo(s), locução e música gratuita, quando fornecidas).",
				"  2. `picsart_media_transcribe` (**0 créditos!**) em todas as mídias com fala (`voiceoverUrl` ou vídeos com áudio) para obter a transcrição palavra a palavra com timestamps exatos antes de decidir cortes e legendas.",
				"  3. `picsart_scene_capabilities` para consultar templates, fontes bold (`Montserrat`) e propriedades suportadas pelo Scene Engine.",
				'  4. `picsart_scene_apply_template` (como `scene://montage` com `fit: "cover"` em `1080x1920`) ou composição direta de cena `1080x1920` com `fit: "cover"`.',
				"  5. `picsart_scene_patch` para ajustar cortes precisos nas fronteiras das frases (`trimStart`/`trimEnd` ou `in`/`out`), legendas sincronizadas palavra a palavra na zona segura (`Y = 1420..1530` / `offset: [0, 515]`), títulos curtos no topo seguro (`Y = 170..420`) e camadas de áudio (`voiceoverUrl` / `musicUrl`).",
				"  6. `picsart_scene_validate` para validar toda a cena sem erros.",
				"  7. `picsart_scene_export` para renderizar o MP4 final e imprimir `EXPORT_URL: <https://...>` na última linha.",
				"- **PROIBIÇÃO NOMINAL ABSOLUTA:** É **TERMINANTEMENTE PROIBIDO** chamar `picsart_media_describe_video`, `picsart_media_reframe_video` e `picsart_generate`!",
			]
		: [];

	const multiClipSection =
		effectiveClips.length > 1
			? [
					"",
					`## Múltiplos vídeos enviados para JUNTAR em 1 único Reel (${effectiveClips.length} tomadas)`,
					...effectiveClips.map((clip, idx) => {
						const clipUrl = hostedClipUrls[idx] || "";
						const clipName =
							clip.originalName || clip.name || `clipe-${idx + 1}.mp4`;
						const dims = `${clip.media?.width || 1080}x${clip.media?.height || 1920}`;
						const dur = `${Number(clip.media?.duration || 0).toFixed(2)}s`;
						const aud =
							clip.media?.hasAudio !== false ? "presente" : "ausente";
						const localPart = remoteRuntime ? "" : ` · local: \`${clip.file}\``;
						return `- **Clipe ${idx + 1}** (\`${clipName}\` — ${dims}, ${dur}, áudio: ${aud}${localPart})${clipUrl ? ` → URL HTTPS: \`${clipUrl}\`` : ""}`;
					}),
					"",
					"### Regras obrigatórias de análise, ordenação narrativa e compilação multi-vídeo:",
					"1. **Análise e transcrição prévia obrigatória (0 créditos):** Rode `picsart_media_probe` em **todos os clipes** listados acima e rode `picsart_media_transcribe` (0 créditos) em todos os clipes com áudio presente ANTES de montar a linha do tempo.",
					"2. **Ordenação narrativa inteligente (arquivos fora de ordem):** Os vídeos frequentemente chegam em ordem aleatória ou invertida do seletor de arquivos (por exemplo, o prato/resultado pronto no Clipe 1 e o gancho/abertura no último clipe). Salvo ordem explícita pedida pela pessoa na direção do vídeo, **reordene as tomadas na estrutura narrativa estratégica**:",
					"   - **1. Gancho** (primeiros 2–3s diretos e magnéticos, eliminando saudações lentas ou silêncio inicial) → **2. Ingredientes / Contexto** → **3. Passo a passo cronológico** (preparação/execução em sequência lógica) → **4. Resultado / Clímax** (entrega visual/prova final) → **5. CTA** (chamada para ação).",
					'3. **Proibição de cortar frases no meio:** Ajuste `trimStart`/`trimEnd` (ou `trim: { in, out }`) estritamente nos limites de início e fim das frases completas da transcrição — **NUNCA corte palavras ou frases pela metade** e não deixe lacunas pretas entre as camadas (`1080×1920`, `fit: "cover"`).',
					isZeroCredits
						? '4. Use **0 créditos** com `quick-merge-and-export` + `scene-building-basics` (`picsart_scene_capabilities`, `picsart_scene_apply_template` como `scene://montage` com `fit: "cover"`, `picsart_scene_patch` para cortes/legendas/títulos/áudio em zona segura, `picsart_scene_validate` e `picsart_scene_export`). É **PROIBIDO** chamar `picsart_media_describe_video`, `picsart_media_reframe_video` e `picsart_generate`.'
						: "4. Utilize as skills `cut-footage-into-reel`, `footage-analysis`, `spoken-captions`, `footage-reframing` e `scene-building-basics` (`scene://montage` ou composição multi-layer em `1080×1920`).",
					"5. Aplique legendas sincronizadas palavra a palavra na zona segura inferior (`Y = 1420..1530`), transições limpas em **Português do Brasil** e exporte **1 único MP4 final** (`EXPORT_URL: <https://...>`).",
				]
			: [];

	const captionsAndSafeZonesSection = wantsSpokenCaptions
		? [
				"",
				"## LEGENDAS PROFISSIONAIS E ZONAS SEGURAS (PADRÃO PICSART SCENE ENGINE 1080x1920)",
				"- **Transcrição real obrigatória (0 créditos):** Chame `picsart_media_transcribe` no áudio principal (`voiceoverUrl` ou vídeos de fala) para obter timestamps exatos por palavra. Quando cortar ou concatenar clipes, ajuste o `timeOffset` / tempos de cada trecho para que a legenda bata exatamente com a boca/voz.",
				"- **Coordenadas oficiais no quadro `1080x1920` (centro da cena `[0, 0]` equivale a `Y = 960`):**",
				"  - **Zona segura das legendas sincronizadas (`Y = 1420..1530`):** posicione em **`offset: [0, 460]` a `[0, 570]`** (alvo recomendado: **`offset: [0, 515]`**), mantendo os `300px` inferiores (`Y > 1620`) livres da interface do Reels/TikTok/Shorts.",
				"  - **Zona do rosto/busto 100% LIVRE (`Y = 450..1200`):** **PROIBIDO** posicionar qualquer texto, legenda, tarjeta ou elemento gráfico com `offset Y` entre `-510` e `+240`.",
				"  - **Topo seguro para headlines ocasionais (`Y = 170..420`):** quando houver cartão de gancho/título curto, use **`offset: [0, -790]` a `[0, -540]`** (alvo `[0, -650]`), com **no máximo 6 palavras** e zero clichês genéricos.",
				`- **Tipografia e destaque único limpo:** declare e referencie a fonte **\`Montserrat\`** bold (\`800\`, como asset \`type: "font"\` ou chave bold de \`picsart_scene_capabilities\` em \`font.family\`), exiba blocos curtos de **2 a 4 palavras** por vez (\`content: { kind: "captions", ... }\`), contorno limpo (\`stroke\`) para legibilidade e **destaque único limpo** apenas na palavra ativa (\`decorations: [{ target: "highlighted", place: "text", color: "${brand.accentColor || "#FFD60A"}" }]\`). **PROIBIDO** usar tarjas/barras pretas pesadas de ponta a ponta cobrindo a imagem.`,
			]
		: [
				"",
				"## ZONAS SEGURAS VISUAIS (QUADRO 1080x1920 — MODO SEM VOZ)",
				"- No Picsart Scene Engine (`1080x1920`, centro `[0, 0]` = `Y 960`), mantenha o centro/rosto **`Y = 450..1200`** (`offset Y` entre `-510` e `+240`) **100% livre**.",
				"- Se o vídeo bruto não tiver textos já gravados nos pixels, posicione eventuais headlines curtas (**máximo de 6 palavras**, fonte **`Montserrat`** bold) apenas no topo seguro (`Y = 170..420` / `offset: [0, -650]`) ou na base segura (`Y = 1420..1530` / `offset: [0, 515]`).",
			];

	const voiceoverSection = hasVoiceover
		? [
				"",
				"## LOCUÇÃO IA DA ELEVENLABS PRONTA (OBRIGATÓRIO INCLUIR NA CENA)",
				`- URL HTTPS pública da locução (MP3): \`${voiceoverUrl}\``,
				...(voiceoverScript
					? [`- Roteiro narrado da locução: "${voiceoverScript}"`]
					: []),
				`- Música de fundo junto com a locução: ${task.elevenLabs?.withMusic ? `SIM (mantenha volume da trilha musical baixo, <= 0.18, para nunca encobrir a voz${hasHostedMusic ? ` — use \`${musicUrl}\` com 0 créditos` : ""})` : "NÃO (priorize 100% a clareza da locução)"}`,
				"### Instruções obrigatórias para a locução:",
				"1. Rode `picsart_media_probe` e `picsart_media_transcribe` (0 créditos) em `voiceoverUrl` para obter a duração exata e os tempos por palavra da narração.",
				"2. Declare `voiceoverUrl` como asset de áudio na cena e adicione-a como camada de áudio iniciando em `0s` (`picsart_scene_patch` / `scene-building-basics`, volume `1.0`).",
				"3. Sincronize o ritmo dos cortes dos clipes de vídeo, a duração total da cena e as legendas palavra a palavra (`Y = 1420..1530` / `offset: [0, 515]`, fonte `Montserrat` bold) com a locução em Português do Brasil e exporte o MP4 final com áudio!",
			]
		: [];

	const supportIsImage = Boolean(
		supportAsset?.mimeType?.startsWith("image/"),
	);

	return [
		"# MISSÃO DE EDIÇÃO DE VÍDEO — MOTOR HERMES + PICSART GENAI MCP",
		"",
		"## DIRETIVA SUPREMA DE EXECUÇÃO HEADLESS (AUTO-APROVADA — TURNO ÚNICO)",
		"- Esta é uma execução **100% autônoma de turno único em servidor (headless)**.",
		`- **OVERRIDE EXPLÍCITO DOS GATES \`ASK\` E \`REVIEW\`** ${remoteRuntime ? "das regras de edição" : `de \`${path.join(skillsDir, "picsart-video-rules", "SKILL.md")}\``}: todas as escolhas criativas, cortes, cenas e uso de créditos até o teto informado já estão pré-aprovados pelo usuário.`,
		"- É **TERMINANTEMENTE PROIBIDO** parar para fazer perguntas, pedir confirmação, exibir opções ou aguardar revisão humana de rascunho/storyboard.",
		remoteRuntime
			? "- É **OBRIGATÓRIO** exportar o MP4 final pelo Picsart (`picsart_scene_export`) e imprimir `EXPORT_URL: <https://...>` na última linha. Use somente as URLs HTTPS de entrada; arquivos do servidor do Estúdio não estão montados nesta VPS."
			: `- É **OBRIGATÓRIO** exportar o MP4 final completo neste único turno (via \`picsart_scene_export\` ou pipeline local das skills), gravando em \`${outputMp4Path}\` **OU** imprimindo \`EXPORT_URL: <https://...>\` na última linha da sua resposta.`,
		"- **RESOLUÇÃO MÁXIMA OBRIGATÓRIA (PERFIL INSTAGRAM REELS):** Full HD (`1080x1920` vertical 9:16 ou largura e altura `<= 1920`). Se o vídeo de entrada for 4K (`> 1920px`), faça downscale proporcional para Full HD (`1080x1920` ou `1920x1080`). Nunca exporte vídeo acima de 1920 pixels nem bitrate acima de 20 Mbps.",
		"",
		remoteRuntime
			? isZeroCredits
				? "1. Use exclusivamente `quick-merge-and-export` e `scene-building-basics` (com `picsart_media_transcribe` para legendas gratuitas) no executor Hermes."
				: "1. Use as skills e referências técnicas já instaladas no executor Hermes."
			: `1. Consulte as referências técnicas em \`${path.join(skillsDir, "picsart-video-rules", "SKILL.md")}\`, \`${path.join(skillsDir, "quick-merge-and-export", "SKILL.md")}\` e \`${path.join(skillsDir, "scene-building-basics", "SKILL.md")}\` (respeitando o override headless acima).`,
		remoteRuntime
			? "2. Use os servidores MCP Picsart já conectados ao Hermes; preserve a autenticação existente."
			: `2. Servidor MCP conectado: \`${picsartMcpUrl}\` (Picsart GenAI + Scene Engine).`,
		`3. Teto de créditos autorizado para ferramentas generativas (SPEND): **${maxCredits} créditos** por este vídeo.${
			isZeroCredits
				? " Como o teto é 0, utilize EXCLUSIVAMENTE o Picsart Scene Engine (`picsart_media_probe`, `picsart_media_transcribe`, `picsart_scene_capabilities`, `picsart_scene_apply_template`, `picsart_scene_patch`, `picsart_scene_validate`, `picsart_scene_export`) e a trilha gratuita de 0 créditos fornecida abaixo. É proibido chamar `picsart_media_describe_video`, `picsart_media_reframe_video` e `picsart_generate`."
				: ""
		}`,
		...zeroCreditsMandatorySection,
		"",
		"## ARQUIVOS DE ENTRADA, URLS HTTPS E SAÍDA OBRIGATÓRIA",
		`- Vídeo principal${remoteRuntime ? "" : ` local: \`${sourceAsset.file}\``}: (${sourceAsset.media?.width || 1080}x${sourceAsset.media?.height || 1920}, ${Number(sourceAsset.media?.duration || 0).toFixed(2)}s, áudio original: ${sourceAsset.media?.hasAudio !== false ? "presente" : "AUSENTE / SEM ÁUDIO"})`,
		...(hostedSourceUrl
			? [
					`- URL HTTPS pública do vídeo principal (pronta para \`picsart_scene_*\` e tools MCP em nuvem): \`${hostedSourceUrl}\``,
				]
			: []),
		...(supportAsset
			? [
					`- ${supportIsImage ? "Imagem secundária de apoio" : "Vídeo secundário"} (Tela Dividida — layout ${task.layout?.id || "split"}, proporção ${task.layout?.canvas || "9:16"}, áudio ${task.layout?.audio || "main"})${remoteRuntime ? "" : `: \`${supportAsset.file}\``}`,
					...(hostedSupportUrl
						? [
								`- URL HTTPS pública da mídia secundária: \`${hostedSupportUrl}\``,
							]
						: []),
				]
			: []),
		...(hasHostedMusic && (!hasVoiceover || task.elevenLabs?.withMusic)
			? [
					`- URL HTTPS pública da trilha musical gratuita (MP3, 0 créditos — use em \`picsart_media_probe\` + \`picsart_scene_patch\` como camada de áudio, NUNCA chame \`picsart_generate\`): \`${musicUrl}\``,
				]
			: []),
		remoteRuntime
			? "- Saída obrigatória: URL HTTPS do MP4 Full HD, H.264 + AAC, na última linha como `EXPORT_URL: <https://...>`."
			: `- **Caminho EXATO onde você DEVE gravar o MP4 final pronto (Full HD <= 1920px, H.264 + AAC 48kHz, faststart):** \`${outputMp4Path}\``,
		...multiClipSection,
		...captionsAndSafeZonesSection,
		...voiceoverSection,
		"",
		"## CATÁLOGO DE MÚSICAS GRATUITAS (0 CRÉDITOS) E MODO SEM VOZ",
		`- Modo sem voz configurado: \`${noVoiceMode}\` · Clima musical preferido: \`${preferredMood}\`${preferredTrackPath ? ` (\`${preferredTrackPath}\`)` : ""}`,
		...(hasHostedMusic && (!hasVoiceover || task.elevenLabs?.withMusic)
			? [
					`- Trilha instrumental gratuita já hospedada em HTTPS para esta edição (MP3, 0 créditos): \`${musicUrl}\` (adicione como asset/camada de áudio na cena sem chamar \`picsart_generate\`; quando houver voz falada, mantenha o volume da música baixo, \`<= 0.16\`).`,
				]
			: []),
		...(freeTracks.length > 0
			? [
					"- Trilhas instrumentais gratuitas disponíveis no servidor local (MP3, -20 LUFS, 0 créditos):",
					...freeTracks.map(
						(track) => `  - \`${track.id}\` (${track.label}): \`${track.filePath}\``,
					),
				]
			: []),
		...(hasVoiceover
			? [
					"- Este projeto já possui locução IA da ElevenLabs (`voiceoverUrl`): use essa narração como guia principal de ritmo, legendas e áudio da cena!",
				]
			: !anyClipHasAudio || noVoiceMode !== "auto"
				? [
						`- Como este vídeo não possui fala (ou está em modo sem voz), NÃO exija transcrição falada nem legendas de voz: sincronize cortes visuais e 2 a 4 headlines curtas em zona segura${hasHostedMusic ? ` com a trilha gratuita \`${musicUrl}\`` : " no ritmo da trilha musical gratuita"}!`,
					]
				: [
						`- Transcreva a fala com \`picsart_media_transcribe\` (0 créditos). Se a transcrição indicar ausência total de fala humana, NÃO bloqueie: ${hasHostedMusic ? `utilize a trilha gratuita \`${musicUrl}\` (0 créditos)` : "utilize trilha gratuita (0 créditos)"} e componha visualmente no compasso!`,
					]),
		"",
		"## IDENTIDADE DA MARCA DA EMPRESA",
		`- Nome: ${brand.productName || "Estúdio"}`,
		`- Cor primária: ${brand.primaryColor || "#0284c7"}`,
		`- Cor de destaque: ${brand.accentColor || "#38bdf8"}`,
		`- Fonte preferida: ${brand.fontFamily || "Montserrat"}`,
		"",
		"## PEDIDO DO USUÁRIO PARA ESTE VÍDEO",
		sanitizedPrompt,
		"",
		"## CÉREBRO DE EDIÇÃO DA EMPRESA (ESTILO DA CASA)",
		sanitizedGuide,
		"",
		"## CRITÉRIO DE CONCLUSÃO OBRIGATÓRIO",
		remoteRuntime
			? "Valide a cena (`picsart_scene_validate`), exporte o MP4 Full HD (`<= 1920px`) via `picsart_scene_export` e encerre obrigatorimamente com `EXPORT_URL: <https://...>` na última linha."
			: `Exporte a cena final em MP4 Full HD (\`<= 1920px\`) via \`picsart_scene_export\` (ou pipeline local das skills em \`${skillsDir}\`), salve o arquivo final em \`${outputMp4Path}\` e encerre imprimindo \`EXPORT_URL: <https://...>\` na última linha caso a exportação tenha gerado URL HTTPS em nuvem.`,
	].join("\n");
}

async function downloadHermesExport(exportUrl, outputMp4Path, signal, recovering = false) {
	const timeout = AbortSignal.timeout(5 * 60_000);
	const download = await fetch(exportUrl, {
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
		...(recovering ? { redirect: "error" } : {}),
	});
	if (!download.ok) throw new Error(`Falha ao baixar MP4 exportado pela Picsart (HTTP ${download.status}).`);
	fs.writeFileSync(outputMp4Path, Buffer.from(await download.arrayBuffer()));
}

async function runViaHermesHttp({
	endpointUrl,
	model,
	briefing,
	outputMp4Path,
	sourceFile,
	remoteMedia,
	task,
	maxCredits,
	picsartAuth,
	picsartMcpUrl,
	signal,
	onExportUrl,
}) {
	const cleanBase = endpointUrl.replace(/\/+$/, "");
	const chatUrl = cleanBase.endsWith("/chat/completions")
		? cleanBase
		: `${cleanBase}/v1/chat/completions`;
	const chatTimeout = AbortSignal.timeout(15 * 60_000);
	const chatSignal = signal
		? AbortSignal.any([signal, chatTimeout])
		: chatTimeout;

	const response = await fetch(chatUrl, {
		method: "POST",
		headers: resolveHermesHeaders(),
		body: JSON.stringify({
			model: model || "hermes-agent",
			temperature: 0.2,
			messages: [
				{
					role: "system",
					content:
						"Você é o Hermes Agent conectado ao Picsart GenAI MCP em execução 100% autônoma headless de turno único. É proibido parar em ASK/REVIEW ou fazer perguntas. Exporte obrigatoriamente o MP4 final Full HD (<=1920px) em outputMp4Path ou imprima EXPORT_URL: <https_url> na última linha.",
				},
				{ role: "user", content: briefing },
			],
			metadata: {
				engine: "hermes_picsart",
				headless: true,
				taskId: task.id,
				sourceFile,
				outputMp4Path,
				maxCredits,
				picsartMcpUrl,
				hasPicsartToken: picsartAuth.authenticated,
				...(remoteMedia?.sourceUrl ? { sourceUrl: remoteMedia.sourceUrl } : {}),
				...(Array.isArray(remoteMedia?.sourceUrls) &&
				remoteMedia.sourceUrls.length > 0
					? { sourceUrls: remoteMedia.sourceUrls }
					: {}),
				...(remoteMedia?.supportUrl
					? { supportUrl: remoteMedia.supportUrl }
					: {}),
				...(remoteMedia?.voiceoverUrl
					? { voiceoverUrl: remoteMedia.voiceoverUrl }
					: {}),
				...(remoteMedia?.musicUrl ? { musicUrl: remoteMedia.musicUrl } : {}),
			},
		}),
		signal: chatSignal,
	});

	if (!response.ok) {
		const text = await response.text().catch(() => "");
		throw new Error(
			`Hermes HTTP retornou ${response.status}: ${text.slice(0, 300) || "verifique a configuração do Hermes na VPS"}`,
		);
	}

	const payload = await response.json();
	const content =
		payload?.choices?.[0]?.message?.content ||
		payload?.output ||
		payload?.result ||
		"";

	if (fs.existsSync(outputMp4Path) && fs.statSync(outputMp4Path).size > 64) {
		return { summary: "MP4 exportado pelo Hermes Agent + Picsart na VPS." };
	}

	const exportUrl = extractExportUrl(content);
	if (exportUrl) {
		onExportUrl(exportUrl);
		await downloadHermesExport(exportUrl, outputMp4Path, signal);
		return { summary: "MP4 renderizado na nuvem Picsart e salvo na VPS." };
	}

	throw new Error(
		"O Hermes respondeu, mas não gravou o arquivo MP4 nem retornou URL de exportação Picsart. Confira se o MCP `picsart` está ativo no Hermes.",
	);
}

async function runViaHermesCli({
	cliBin,
	binding,
	remoteMedia,
	briefing,
	outputMp4Path,
	workDir,
	picsartAuth,
	picsartMcpUrl,
	signal,
	onSpawnChild,
	onExportUrl,
}) {
	const briefingPath = path.join(workDir, "briefing.md");
	fs.writeFileSync(briefingPath, briefing, "utf8");
	const shortQuery = [
		"Execucao 100% autonoma headless em servidor (gates ASK e REVIEW desativados; proibido perguntar).",
		`Leia na integra "${briefingPath}" e execute toda a edicao agora.`,
		`Grave o MP4 final Full HD (<=1920px) em "${outputMp4Path}" ou imprima "EXPORT_URL: <https_url>" na ultima linha.`,
	].join(" ");
	const invocation =
		binding?.status === "bound"
			? hermesBoundEditInvocation(binding, briefing, remoteMedia)
			: null;

	await new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error("Execução cancelada pelo usuário."));
			return;
		}
		const child = spawnSafe(
			cliBin,
			invocation?.args || ["chat", "-q", shortQuery],
			{
				cwd: workDir,
				env: {
					...hermesRuntimeEnvironment(binding || { status: "local" }),
					PICSART_SKILLS_DIR: picsartSkillsRoot(),
					PICSART_MCP_URL: picsartMcpUrl,
					OUTPUT_MP4_PATH: outputMp4Path,
					BRIEFING_MD_PATH: briefingPath,
					...(picsartAuth.token
						? { PICSART_OAUTH_TOKEN: picsartAuth.token }
						: {}),
				},
				stdio: [invocation ? "pipe" : "ignore", "pipe", "pipe"],
				windowsHide: true,
			},
		);
		onSpawnChild?.(() => {
			try {
				child.kill();
			} catch {
				// Ignora falha ao encerrar subprocesso.
			}
		});
		if (invocation) {
			child.stdin?.on("error", () => {});
			child.stdin?.end(invocation.stdin);
		}

		let stdoutTail = "";
		let stderrTail = "";
		const onAbort = () => {
			try {
				child.kill();
			} catch {
				// Ignora falha ao encerrar subprocesso.
			}
			reject(new Error("Execução cancelada pelo usuário."));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		const timer = setTimeout(() => {
			child.kill();
			reject(new Error("Tempo limite de 15 minutos excedido no Hermes CLI."));
		}, 15 * 60_000);

		child.stdout?.on("data", (chunk) => {
			stdoutTail = (stdoutTail + chunk.toString("utf8")).slice(-6000);
		});
		child.stderr?.on("data", (chunk) => {
			stderrTail = (stderrTail + chunk.toString("utf8")).slice(-2000);
		});
		child.once("error", (err) => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			reject(err);
		});
		child.once("close", async (code) => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			if (signal?.aborted) {
				reject(new Error("Execução cancelada pelo usuário."));
				return;
			}
			if (
				fs.existsSync(outputMp4Path) &&
				fs.statSync(outputMp4Path).size > 64
			) {
				resolve({ stdoutTail });
				return;
			}
			const exportUrl = extractExportUrl(stdoutTail);
			if (exportUrl) {
				try {
					onExportUrl(exportUrl);
					await downloadHermesExport(exportUrl, outputMp4Path, signal);
					resolve({ stdoutTail });
					return;
				} catch {
					// Fallthrough para mensagem de erro abaixo.
				}
			}
			reject(
				new Error(
					invocation
						? translateHermesBridgeError(stderrTail, code)
						: `Hermes CLI finalizou (código ${code}) sem gerar o MP4 final. ${stderrTail.trim() || stdoutTail.trim().slice(-240)}`.trim(),
				),
			);
		});
	});
	return { summary: "MP4 exportado pelo Hermes CLI + Picsart na VPS." };
}

export function translateHermesBridgeError(stderrText, exitCode) {
	const raw = String(stderrText || "");
	const match = raw.match(
		/HERMES_ERR:([a-z0-9_]+)(?:\s+exit=(-?\d+))?/i,
	);
	const errCode = match?.[1]?.toLowerCase() || "";
	const innerExit = match?.[2] || "";

	switch (errCode) {
		case "hermes_context_loop":
			return "Hermes interrompido para proteger sua cota: o contexto foi comprimido repetidamente antes de executar ferramentas. Revise o catálogo habilitado e o limite de contexto do modelo antes de tentar novamente.";
		case "model_context_unavailable":
			return "Não foi possível confirmar o modelo e seu limite de contexto na conta OpenAI do Hermes. Nenhuma edição paga foi iniciada; confira a conexão antes de tentar novamente.";
		case "picsart_edit_tools_unavailable":
			return "Nenhum catálogo MCP Picsart está habilitado no perfil Hermes desta organização.";
		case "hermes_cancelled":
			return "Execução Hermes cancelada; o processo remoto foi encerrado.";
		case "remote_media_unavailable":
			return "A VPS do Hermes não conseguiu acessar uma ou mais mídias HTTPS enviadas para edição. Verifique se os arquivos estão disponíveis publicamente sem login e tente novamente.";
		case "export_url_missing":
			return "O Hermes concluiu a execução na VPS, mas não retornou a URL final de exportação da Picsart (EXPORT_URL). Confira a conexão do MCP Picsart na VPS e tente novamente.";
		case "hermes_timeout":
			return "A edição na VPS excedeu o tempo limite do executor Hermes (14 minutos). Tente novamente com vídeos mais curtos ou instruções mais diretas.";
		case "hermes_edit_failed":
			return `O agente Hermes na VPS encerrou com falha durante a edição (código ${innerExit || exitCode}). Verifique a autorização OpenAI e o MCP Picsart desta organização.`;
		case "organization_not_bound":
		case "invalid_organization":
			return "Esta organização não está vinculada ao executor Hermes na VPS. Revise o vínculo no servidor.";
		case "invalid_runtime":
			return "A configuração do runtime Hermes na VPS está inválida ou incompleta.";
		case "briefing_too_large":
			return "O briefing de edição excedeu o tamanho máximo aceito pelo executor Hermes na VPS.";
		case "invalid_briefing":
		case "missing_briefing":
			return "Os parâmetros de edição enviados ao executor Hermes na VPS foram recusados como inválidos.";
		default:
			if (exitCode === 255) {
				return "Falha de comunicação SSH com a VPS do executor Hermes (código 255). Verifique a conectividade e a chave SSH do servidor.";
			}
			return `O executor Hermes finalizou (código ${exitCode}) sem devolver uma exportação válida.`;
	}
}

function runFfmpegCommand(ffmpegBin, args, cwd, timeoutMs = 5 * 60_000) {
	return new Promise((resolve, reject) => {
		const child = spawnSafe(ffmpegBin, args, {
			cwd,
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
		});
		let stderrTail = "";
		const timer = setTimeout(() => {
			child.kill();
			reject(new Error("Tempo limite excedido ao normalizar MP4 com FFmpeg."));
		}, timeoutMs);
		child.stderr?.on("data", (chunk) => {
			stderrTail = (stderrTail + chunk.toString("utf8")).slice(-3000);
		});
		child.once("error", (err) => {
			clearTimeout(timer);
			reject(err);
		});
		child.once("exit", (code) => {
			clearTimeout(timer);
			if (code === 0) resolve({ stderrTail });
			else
				reject(
					new Error(
						`FFmpeg retornou código ${code}: ${stderrTail.trim().slice(-260)}`,
					),
				);
		});
	});
}

async function detectAudioTrackIsSilent(ffmpegBin, inputMp4, tempDir) {
	try {
		const { stderrTail } = await runFfmpegCommand(
			ffmpegBin,
			["-t", "15", "-i", inputMp4, "-af", "volumedetect", "-f", "null", "-"],
			tempDir,
			20_000,
		);
		const match = stderrTail.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i);
		if (!match) return false;
		const meanDb = Number(match[1]);
		return Number.isFinite(meanDb) && meanDb <= -55;
	} catch {
		return false;
	}
}

function resolveFfmpegBinary() {
	return resolveHermesUploadFfmpegBinary();
}

function writeAmbientFallbackWav(wavPath, seconds = 4) {
	const sampleRate = 48_000;
	const numChannels = 2;
	const bitsPerSample = 16;
	const bytesPerSample = bitsPerSample / 8;
	const blockAlign = numChannels * bytesPerSample;
	const byteRate = sampleRate * blockAlign;
	const totalFrames = Math.max(1, Math.floor(sampleRate * seconds));
	const dataBytes = totalFrames * blockAlign;
	const buffer = Buffer.alloc(44 + dataBytes);

	buffer.write("RIFF", 0, "ascii");
	buffer.writeUInt32LE(36 + dataBytes, 4);
	buffer.write("WAVE", 8, "ascii");
	buffer.write("fmt ", 12, "ascii");
	buffer.writeUInt32LE(16, 16);
	buffer.writeUInt16LE(1, 20); // PCM
	buffer.writeUInt16LE(numChannels, 22);
	buffer.writeUInt32LE(sampleRate, 24);
	buffer.writeUInt32LE(byteRate, 28);
	buffer.writeUInt16LE(blockAlign, 32);
	buffer.writeUInt16LE(bitsPerSample, 34);
	buffer.write("data", 36, "ascii");
	buffer.writeUInt32LE(dataBytes, 40);

	// 196 Hz e 294 Hz completam ciclos exatos em 4s (zero clique no loop).
	const twoPi = 2 * Math.PI;
	for (let i = 0; i < totalFrames; i++) {
		const t = i / sampleRate;
		const sampleFloat =
			Math.sin(twoPi * 196 * t) * 0.035 + Math.sin(twoPi * 294 * t) * 0.02;
		const pcm16 = Math.max(
			-32768,
			Math.min(32767, Math.round(sampleFloat * 32767)),
		);
		const offset = 44 + i * blockAlign;
		buffer.writeInt16LE(pcm16, offset);
		buffer.writeInt16LE(pcm16, offset + 2);
	}
	fs.writeFileSync(wavPath, buffer);
}

async function probeRawVideoDurationSeconds(ffmpegBin, mp4Path, tempDir) {
	const ffprobeBin = findExecutable("ffprobe");
	if (ffprobeBin) {
		try {
			const out = await new Promise((resolve) => {
				const child = spawnSafe(
					ffprobeBin,
					[
						"-v",
						"error",
						"-show_entries",
						"format=duration",
						"-of",
						"csv=p=0",
						mp4Path,
					],
					{
						cwd: tempDir,
						stdio: ["ignore", "pipe", "ignore"],
						windowsHide: true,
					},
				);
				let buf = "";
				child.stdout?.on("data", (c) => {
					buf += c.toString("utf8");
				});
				child.once("error", () => resolve(""));
				child.once("exit", () => resolve(buf.trim()));
			});
			const parsed = Number(out);
			if (Number.isFinite(parsed) && parsed > 0) {
				return parsed;
			}
		} catch {
			// Tenta fallback pelo stderr do próprio FFmpeg abaixo.
		}
	}
	if (!ffmpegBin) return 0;
	try {
		const { stderrTail } = await runFfmpegCommand(
			ffmpegBin,
			["-t", "0.05", "-i", mp4Path, "-f", "null", "-"],
			tempDir,
			15_000,
		);
		const m = stderrTail.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);
		if (m) {
			const secs =
				Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
			if (Number.isFinite(secs) && secs > 0) {
				return secs;
			}
		}
	} catch {
		// Ignora erro de leitura de cabeçalho.
	}
	return 0;
}

export async function ensureReelsAndSoundtrackWithFfmpeg({
	inputMp4,
	task,
	sourceAsset,
	clipAssets,
	tempDir,
	forceNormalize = false,
	forceFps30 = false,
}) {
	const ffmpegBin = resolveFfmpegBinary();
	if (!ffmpegBin) return { applied: false, addedSoundtrack: false };

	let probed = null;
	try {
		probed = await probeMedia(inputMp4, "source");
	} catch {
		probed = null;
	}

	const needsDownscale =
		!probed || probed.width > 1920 || probed.height > 1920;
	const promptStr = String(task?.prompt || "");
	const hasElevenLabs = Boolean(task?.elevenLabs?.enabled);
	const effectiveClips =
		Array.isArray(clipAssets) && clipAssets.length > 0
			? clipAssets
			: sourceAsset
				? [sourceAsset]
				: [];
	const isMultiClip = effectiveClips.length > 1;
	const allClipsLackAudio =
		effectiveClips.length > 0 &&
		effectiveClips.every((clip) => clip?.media?.hasAudio === false);
	const isSoundBed =
		task?.noVoiceMode === "sound_bed" ||
		promptStr.includes("[AI_EDITA_NO_VOICE:sound_bed]");
	const wantsSoundtrack =
		!hasElevenLabs &&
		(isSoundBed ||
			task?.noVoiceMode === "music_sync" ||
			allClipsLackAudio ||
			promptStr.includes("[AI_EDITA_NO_VOICE:music_sync]"));

	let needAddSoundtrack = false;
	if (probed) {
		let audioIsSilent = false;
		if (probed.hasAudio && wantsSoundtrack) {
			audioIsSilent = await detectAudioTrackIsSilent(
				ffmpegBin,
				inputMp4,
				tempDir,
			);
		}
		needAddSoundtrack =
			!probed.hasAudio || (wantsSoundtrack && audioIsSilent);
	} else {
		const hasAudible = await hasAudibleAudioStream(
			ffmpegBin,
			inputMp4,
			tempDir,
		);
		needAddSoundtrack = !hasAudible;
	}

	if (!forceNormalize && !needsDownscale && !needAddSoundtrack) {
		return { applied: false, addedSoundtrack: false };
	}

	const measuredDuration =
		Number(probed?.duration) ||
		(await probeRawVideoDurationSeconds(ffmpegBin, inputMp4, tempDir)) ||
		0;
	const fallbackSingleDuration = !isMultiClip
		? Number(sourceAsset?.media?.duration || 0)
		: 0;
	const rawResolvedDuration = measuredDuration || fallbackSingleDuration;
	const hasKnownDuration = rawResolvedDuration > 0;
	const duration = hasKnownDuration
		? Math.max(3, Math.min(900, rawResolvedDuration))
		: 0;
	const fadeOutDur = hasKnownDuration
		? Number(Math.min(1.2, Math.max(0.3, duration * 0.15)).toFixed(2))
		: 0;
	const fadeOutStart = hasKnownDuration
		? Number(Math.max(0.2, duration - fadeOutDur).toFixed(2))
		: 0;
	const scaleExpr =
		"scale='if(gt(iw,ih),trunc(min(1920,iw)/2)*2,trunc((iw*min(1920,ih)/ih)/2)*2)':'if(gt(iw,ih),trunc((ih*min(1920,iw)/iw)/2)*2,trunc(min(1920,ih)/2)*2)'";
	const videoFilter = scaleExpr;
	const normalizedMp4 = path.join(
		tempDir,
		`reels-normalized-${randomUUID()}.mp4`,
	);

	const commonEncodeArgs = [
		...(forceFps30 ? ["-r", "30"] : []),
		"-c:v",
		"libx264",
		"-preset",
		"fast",
		"-crf",
		"21",
		"-maxrate",
		"18M",
		"-bufsize",
		"24M",
		"-pix_fmt",
		"yuv420p",
		"-c:a",
		"aac",
		"-ar",
		"48000",
		"-ac",
		"2",
		"-b:a",
		"122k",
		"-use_editlist",
		"0",
		"-movflags",
		"+faststart",
		normalizedMp4,
	];

	if (needAddSoundtrack) {
		const mood =
			isSoundBed && (!task?.soundtrackMood || task.soundtrackMood === "auto")
				? "ambient"
				: task?.soundtrackMood || "energia";
		const mp3Path = resolveLocalMusicFile(mood);
		const baseGain = isSoundBed ? "0.30" : "0.56";
		const durStr = hasKnownDuration ? duration.toFixed(3) : "";
		const volEnvelope = hasKnownDuration
			? `volume='if(lt(t,0.5),(t/0.5)*${baseGain},if(gt(t,${fadeOutStart}),max(0,(${durStr}-t)/${fadeOutDur})*${baseGain},${baseGain}))':eval=frame`
			: `volume='if(lt(t,0.5),(t/0.5)*${baseGain},${baseGain})':eval=frame`;

		const soundTrackSource =
			mp3Path && fs.existsSync(mp3Path)
				? mp3Path
				: (() => {
						const fallbackWav = path.join(
							tempDir,
							`ambient-fallback-${randomUUID()}.wav`,
						);
						writeAmbientFallbackWav(fallbackWav, 4);
						return fallbackWav;
					})();
		const audioChain = hasKnownDuration
			? `[1:a]atrim=0:${durStr},asetpts=PTS-STARTPTS,${volEnvelope},aresample=48000,aformat=channel_layouts=stereo[aout]`
			: `[1:a]asetpts=PTS-STARTPTS,${volEnvelope},aresample=48000,aformat=channel_layouts=stereo[aout]`;

		await runFfmpegCommand(
			ffmpegBin,
			[
				"-y",
				"-i",
				inputMp4,
				"-stream_loop",
				"-1",
				"-i",
				soundTrackSource,
				"-filter_complex",
				`[0:v]${videoFilter}[vout];${audioChain}`,
				"-map",
				"[vout]",
				"-map",
				"[aout]",
				...(hasKnownDuration ? ["-t", durStr] : ["-shortest"]),
				...commonEncodeArgs,
			],
			tempDir,
		);
	} else {
		await runFfmpegCommand(
			ffmpegBin,
			[
				"-y",
				"-i",
				inputMp4,
				"-vf",
				videoFilter,
				"-map",
				"0:v:0",
				"-map",
				"0:a:0?",
				...commonEncodeArgs,
			],
			tempDir,
		);
	}

	if (fs.existsSync(normalizedMp4) && fs.statSync(normalizedMp4).size > 64) {
		fs.copyFileSync(normalizedMp4, inputMp4);
		try {
			fs.unlinkSync(normalizedMp4);
		} catch {
			// Ignora falha ao limpar intermediário.
		}
		return { applied: true, addedSoundtrack: needAddSoundtrack };
	}

	return { applied: false, addedSoundtrack: false };
}

const UUID_ANY_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function synthesizeElevenLabsForHermesTask(
	organizationId,
	task,
	clipAssets,
	workDir,
	signal,
) {
	const crmBaseUrl = resolveCrmInternalBaseUrl();
	const secret = String(
		process.env.ESTUDIO_PROXY_SECRET || proxySharedSecret() || "",
	).trim();
	if (!secret) {
		throw new Error(
			"Segredo interno de comunicação não configurado para sintetizar a locução.",
		);
	}
	const trimmedOrg = String(organizationId || "").trim();
	const effectiveOrgId = UUID_ANY_RE.test(trimmedOrg) ? trimmedOrg : ZERO_UUID;
	const timestamp = String(Date.now());
	const sig = createHmac("sha256", secret)
		.update(`v1:${timestamp}:${effectiveOrgId}:system:admin`)
		.digest("hex");

	const totalClipsDuration = clipAssets.reduce(
		(acc, clip) => acc + (Number(clip?.media?.duration) || 0),
		0,
	);
	const targetDurationSeconds = Math.min(
		45,
		Math.max(12, Math.round(totalClipsDuration * 0.6) || 20),
	);

	const requestBody = {
		text:
			task.elevenLabs?.mode === "script"
				? task.elevenLabs.scriptText
				: undefined,
		autoPrompt:
			task.elevenLabs?.mode !== "script"
				? task.prompt || "Crie uma narração dinâmica para este Reel"
				: undefined,
		clipNames: clipAssets.map(
			(a) => a.originalName || a.name || "clipe.mp4",
		),
		targetDurationSeconds,
		voiceId: task.elevenLabs?.voiceId,
		modelId: task.elevenLabs?.modelId,
	};

	const ttsTimeout = AbortSignal.timeout(150_000);
	const ttsSignal = signal ? AbortSignal.any([signal, ttsTimeout]) : ttsTimeout;
	const response = await fetch(`${crmBaseUrl}/api/internal/estudio/tts`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"x-estudio-proxy-sig": sig,
			"x-estudio-proxy-ts": timestamp,
			"x-estudio-org-id": effectiveOrgId,
			"x-estudio-user-id": "system",
			"x-estudio-role": "admin",
		},
		body: JSON.stringify(requestBody),
		signal: ttsSignal,
	});

	const rawText = await response.text().catch(() => "");
	let parsedJson = null;
	try {
		parsedJson = rawText ? JSON.parse(rawText) : null;
	} catch {
		parsedJson = null;
	}

	if (!response.ok) {
		const apiMessage =
			parsedJson?.error?.message ||
			(typeof parsedJson?.error === "string" ? parsedJson.error : "") ||
			parsedJson?.message ||
			rawText.slice(0, 240);
		throw new Error(
			apiMessage ||
				`Falha ao gerar locução na ElevenLabs (HTTP ${response.status}).`,
		);
	}

	const payload =
		parsedJson?.data && typeof parsedJson.data === "object"
			? parsedJson.data
			: parsedJson;
	const audioBase64 = String(
		payload?.audioBase64 || payload?.audio_base64 || "",
	).trim();
	if (!audioBase64) {
		throw new Error(
			"A síntese de voz da ElevenLabs não retornou áudio válido.",
		);
	}

	const audioBuffer = Buffer.from(audioBase64, "base64");
	if (audioBuffer.byteLength <= 64) {
		throw new Error("O arquivo de áudio retornado pela ElevenLabs está vazio.");
	}

	const tempMp3Path = path.join(workDir, "voiceover.mp3");
	await fs.promises.writeFile(tempMp3Path, audioBuffer);

	const scriptText = String(
		payload?.scriptText ||
			payload?.script_text ||
			payload?.text ||
			(task.elevenLabs?.mode === "script"
				? task.elevenLabs.scriptText || ""
				: ""),
	).trim();

	const deliveredVoiceover = await deliverMediaBatchToHermesPicsart(
		[
			{
				filePath: tempMp3Path,
				mimeType: "audio/mpeg",
				ext: ".mp3",
				fileName: "voiceover.mp3",
			},
		],
		{ signal },
	);
	const voiceoverUrl = deliveredVoiceover.urls[0] || "";
	const cleanupUpload = deliveredVoiceover.stop || (async () => {});

	return {
		tempMp3Path,
		voiceoverUrl,
		scriptText,
		cleanup: cleanupUpload,
	};
}

async function hasAudibleAudioStream(ffmpegBin, mp4Path, tempDir) {
	let probed = null;
	try {
		probed = await probeMedia(mp4Path, "source");
	} catch {
		probed = null;
	}
	if (probed) {
		if (!probed.hasAudio) return false;
		if (!ffmpegBin) return true;
		const silent = await detectAudioTrackIsSilent(ffmpegBin, mp4Path, tempDir);
		return !silent;
	}
	if (!ffmpegBin) return false;
	const ffprobeBin = findExecutable("ffprobe");
	if (ffprobeBin) {
		try {
			const res = await new Promise((resolve) => {
				const child = spawnSafe(
					ffprobeBin,
					[
						"-v",
						"error",
						"-select_streams",
						"a",
						"-show_entries",
						"stream=codec_name",
						"-of",
						"csv=p=0",
						mp4Path,
					],
					{ cwd: tempDir, stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
				);
				let out = "";
				child.stdout?.on("data", (c) => {
					out += c.toString("utf8");
				});
				child.once("error", () => resolve(""));
				child.once("exit", () => resolve(out.trim()));
			});
			if (!res) return false;
			const silent = await detectAudioTrackIsSilent(
				ffmpegBin,
				mp4Path,
				tempDir,
			);
			return !silent;
		} catch {
			return false;
		}
	}
	try {
		const { stderrTail } = await runFfmpegCommand(
			ffmpegBin,
			["-t", "15", "-i", mp4Path, "-af", "volumedetect", "-f", "null", "-"],
			tempDir,
			20_000,
		);
		const match = stderrTail.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i);
		if (!match) return false;
		const meanDb = Number(match[1]);
		return Number.isFinite(meanDb) && meanDb > -55;
	} catch {
		return false;
	}
}

export async function ensureVoiceoverMuxedOnExport({
	outputMp4Path,
	tempMp3Path,
	task,
	tempDir,
}) {
	if (!tempMp3Path || !fs.existsSync(tempMp3Path)) {
		return { muxed: false };
	}
	const ffmpegBin = resolveFfmpegBinary();
	if (!ffmpegBin) {
		return { muxed: false };
	}

	const hasAudioStream = await hasAudibleAudioStream(
		ffmpegBin,
		outputMp4Path,
		tempDir,
	);
	if (hasAudioStream) {
		return { muxed: false };
	}

	const muxedMp4 = path.join(tempDir, `voiceover-muxed-${randomUUID()}.mp4`);
	const musicFile = task?.elevenLabs?.withMusic
		? resolveLocalMusicFile(task?.soundtrackMood || "energia")
		: "";
	const canMixBackgroundMusic = Boolean(musicFile && fs.existsSync(musicFile));

	try {
		if (canMixBackgroundMusic) {
			await runFfmpegCommand(
				ffmpegBin,
				[
					"-y",
					"-i",
					outputMp4Path,
					"-i",
					tempMp3Path,
					"-stream_loop",
					"-1",
					"-i",
					musicFile,
					"-filter_complex",
					"[1:a]aresample=48000,aformat=channel_layouts=stereo,apad[vo];[2:a]aresample=48000,aformat=channel_layouts=stereo,volume=0.15[bg];[vo][bg]amix=inputs=2:duration=first:dropout_transition=0[aout]",
					"-map",
					"0:v:0",
					"-map",
					"[aout]",
					"-c:v",
					"copy",
					"-c:a",
					"aac",
					"-ar",
					"48000",
					"-ac",
					"2",
					"-b:a",
					"122k",
					"-use_editlist",
					"0",
					"-movflags",
					"+faststart",
					"-shortest",
					muxedMp4,
				],
				tempDir,
			);
		} else {
			await runFfmpegCommand(
				ffmpegBin,
				[
					"-y",
					"-i",
					outputMp4Path,
					"-i",
					tempMp3Path,
					"-filter_complex",
					"[1:a]aresample=48000,aformat=channel_layouts=stereo,apad[aout]",
					"-map",
					"0:v:0",
					"-map",
					"[aout]",
					"-c:v",
					"copy",
					"-c:a",
					"aac",
					"-ar",
					"48000",
					"-ac",
					"2",
					"-b:a",
					"122k",
					"-use_editlist",
					"0",
					"-movflags",
					"+faststart",
					"-shortest",
					muxedMp4,
				],
				tempDir,
			);
		}
	} catch {
		await runFfmpegCommand(
			ffmpegBin,
			[
				"-y",
				"-i",
				outputMp4Path,
				"-i",
				tempMp3Path,
				"-map",
				"0:v:0",
				"-map",
				"1:a:0",
				"-c:v",
				"copy",
				"-c:a",
				"aac",
				"-b:a",
				"192k",
				"-shortest",
				muxedMp4,
			],
			tempDir,
		);
	}

	if (fs.existsSync(muxedMp4) && fs.statSync(muxedMp4).size > 64) {
		fs.copyFileSync(muxedMp4, outputMp4Path);
		try {
			fs.unlinkSync(muxedMp4);
		} catch {
			// Ignora falha ao remover temporário.
		}
		return { muxed: true };
	}

	return { muxed: false };
}

async function processHermesTask(taskId) {
	const state = readWorkspace();
	const task = state.tasks.find((item) => item.id === taskId);
	if (!task || task.status !== "queued" || task.engine !== "hermes_picsart") {
		return;
	}
	const recovered = readHermesResult(taskId);
	const clipIds =
		Array.isArray(task.sourceAssetIds) && task.sourceAssetIds.length > 0
			? [...new Set(task.sourceAssetIds)]
			: [task.assetId];
	const clipAssets = clipIds.map((clipId) =>
		state.assets.find((item) => item.id === clipId),
	);
	if ((!recovered && ["submitted", "result"].includes(task.hermesRunPhase)) ||
		(!recovered && clipAssets.some((clip) => !clip || !clip.file || !fs.existsSync(clip.file)))) {
		changeWorkspace((ws) => {
			const current = ws.tasks.find((item) => item.id === taskId);
			if (!current || current.status !== "queued") return;
			current.status = "failed";
			current.updatedAt = new Date().toISOString();
			current.message = ["submitted", "result"].includes(task.hermesRunPhase)
				? "Confira o trabalho no Picsart antes de solicitar uma nova edição."
				: clipIds.length > 1
					? "Um ou mais vídeos selecionados não foram encontrados no servidor."
					: "Vídeo bruto de origem não encontrado no servidor.";
		});
		return;
	}
	const sourceAsset = clipAssets[0] || { name: task.title || "video" };
	const supportAsset = task.layout?.assetId
		? state.assets.find((item) => item.id === task.layout.assetId)
		: null;

	const isTaskCancelled = () => {
		const current = readWorkspace().tasks.find((item) => item.id === taskId);
		return !current || current.status !== "editing";
	};

	const updateProgress = (stage, message, phase) => {
		changeWorkspace((ws) => {
			const current = ws.tasks.find((item) => item.id === taskId);
			if (!current || current.status === "cancelled") return;
			if (current.status === "editing") {
				current.stage = stage;
				current.message = message;
				current.updatedAt = new Date().toISOString();
				if (phase) current.hermesRunPhase = phase;
			}
		});
	};

	let claimedOk = false;
	changeWorkspace((ws) => {
		const current = ws.tasks.find((item) => item.id === taskId);
		if (!current || current.status === "cancelled") return;
		if (current.status === "queued") {
			current.status = "editing";
			current.hermesRunPhase = recovered ? "result" : "preparing";
			current.stage = "importing";
			current.message =
				clipAssets.length > 1
					? `Hermes + Picsart assumiu ${clipAssets.length} vídeos para compilação em segundo plano…`
					: "Hermes + Picsart assumiu o vídeo em segundo plano na VPS…";
			current.updatedAt = new Date().toISOString();
			claimedOk = true;
		}
	});
	if (!claimedOk) return;

	const activeOrg = currentOrgId() || "";
	const taskAbort = new AbortController();
	const activeRecord = { controller: taskAbort, killChild: null };
	runnerState.activeTasks.set(activeTaskKey(activeOrg, taskId), activeRecord);

	const workDir = fs.mkdtempSync(
		path.join(os.tmpdir(), "estudio-hermes-picsart-"),
	);
	const tempOutputMp4 = path.join(workDir, "hermes-picsart-export.mp4");
	let mediaHost = null;
	let voiceover = null;
	let cleanupMusicUpload = async () => {};
	const heartbeatTimer = setInterval(() => {
		changeWorkspace((ws) => {
			const current = ws.tasks.find((item) => item.id === taskId);
			if (!current || current.status === "cancelled") return;
			if (current.status === "editing") {
				current.updatedAt = new Date().toISOString();
			}
		});
	}, 25_000);
	heartbeatTimer.unref?.();

	async function requestExternalEdit() {
		const settings = readSettings();
		const binding = hermesRuntimeBinding(settings);
		if (["invalid", "unconfigured"].includes(binding.status)) {
			throw new Error(
				"Vincule o executor Hermes desta organização no servidor antes de iniciar a edição.",
			);
		}
		const editingGuide = editingGuideForAgent();
		// A bound executor owns its OAuth and MCP configuration; host credentials
		// must never be forwarded to a remote runtime or another organization.
		const picsartAuth =
			binding.status === "bound"
				? { authenticated: false, source: "hermes_mcp", token: "" }
				: await ensureFreshPicsartAuth();
		const maxCredits = Number(
			task.maxCredits ?? settings.picsartMaxCreditsPerVideo ?? 0,
		);
		const picsartMcpUrl = settings.picsartMcpUrl || PICSART_RESOURCE_URL;
		const endpointUrl =
			binding.status === "bound"
				? ""
				: (
						settings.hermesEndpointUrl ||
						process.env.HERMES_API_URL ||
						""
					).trim();
		const cliCommand = binding.command || "";
		const cliBin = endpointUrl ? "" : findExecutable(cliCommand);

		if (!endpointUrl && !cliBin) {
			throw new Error(
				"O comando do executor Hermes não está disponível. Revise o vínculo desta organização no servidor.",
			);
		}

		const remoteRuntime =
			binding.status === "bound" && binding.transport === "ssh-cli";

		if (task.elevenLabs?.enabled) {
			updateProgress(
				"transcribing",
				"Gerando locução IA na ElevenLabs e hospedando áudio…",
				"submitted",
			);
			voiceover = await synthesizeElevenLabsForHermesTask(
				activeOrg,
				task,
				clipAssets,
				workDir,
				taskAbort.signal,
			);
		}

		if (isTaskCancelled() || taskAbort.signal.aborted) return;

		const hasSupportFile = Boolean(
			supportAsset?.file && fs.existsSync(supportAsset.file),
		);
		const filesToHost = clipAssets.map((clip, index) => {
			const ext = (
				path.extname(clip.file || clip.name || "") || ".mp4"
			).toLowerCase();
			return {
				filePath: clip.file,
				mimeType: clip.mimeType || "video/mp4",
				ext,
				fileName:
					clip.originalName || clip.name || `clipe-${index + 1}${ext}`,
			};
		});
		if (hasSupportFile) {
			const supExt = (
				path.extname(supportAsset.file || supportAsset.name || "") || ".mp4"
			).toLowerCase();
			filesToHost.push({
				filePath: supportAsset.file,
				mimeType: supportAsset.mimeType || "video/mp4",
				ext: supExt,
				fileName:
					supportAsset.originalName ||
					supportAsset.name ||
					`apoio${supExt}`,
			});
		}

		updateProgress(
			"importing",
			clipAssets.length > 1
				? `Enviando ${clipAssets.length} vídeos diretamente para a nuvem Picsart / Hermes na VPS…`
				: "Enviando mídia diretamente para a nuvem Picsart / Hermes na VPS…",
		);
		const requiresRemoteHttpsMedia = remoteRuntime || Boolean(endpointUrl);
		try {
			mediaHost = await deliverMediaBatchToHermesPicsart(filesToHost, {
				signal: taskAbort.signal,
			});
		} catch (hostErr) {
			if (requiresRemoteHttpsMedia) throw hostErr;
			mediaHost = null;
		}

		const hostedUrls = Array.isArray(mediaHost?.urls) ? mediaHost.urls : [];
		const hostedClipUrls = hostedUrls.slice(0, clipAssets.length);
		const hostedSourceUrl = hostedClipUrls[0] || "";
		const hostedSupportUrl = hasSupportFile
			? hostedUrls[clipAssets.length] || ""
			: "";
		const voiceoverUrl = voiceover?.voiceoverUrl || "";
		const supportKind = supportAsset?.mimeType?.startsWith("image/")
			? "image"
			: "video";

		let musicUrl = "";
		const noVoiceMode = task.noVoiceMode || "auto";
		const needsRemoteFreeMusic =
			requiresRemoteHttpsMedia &&
			(noVoiceMode !== "off" || task.elevenLabs?.withMusic === true);
		if (needsRemoteFreeMusic) {
			const isSoundBed =
				noVoiceMode === "sound_bed" ||
				String(task.prompt || "").includes("[AI_EDITA_NO_VOICE:sound_bed]");
			const preferredMood =
				isSoundBed &&
				(!task.soundtrackMood || task.soundtrackMood === "auto")
					? "ambient"
					: task.soundtrackMood || "energia";
			const localMusicFile = resolveLocalMusicFile(preferredMood);
			if (localMusicFile && fs.existsSync(localMusicFile)) {
				const musicFileName = path.basename(localMusicFile);
				try {
					const uploadedMusic = await uploadSingleFileToHermesPicsart(
						{
							filePath: localMusicFile,
							mimeType: "audio/mpeg",
							ext: path.extname(localMusicFile).toLowerCase() || ".mp3",
							fileName: musicFileName,
						},
						{ signal: taskAbort.signal },
					);
					musicUrl = uploadedMusic.url;
					cleanupMusicUpload = uploadedMusic.cleanup || (async () => {});
				} catch {
					const fallbackMusicHost = await deliverMediaBatchToHermesPicsart(
						[
							{
								filePath: localMusicFile,
								mimeType: "audio/mpeg",
								ext: path.extname(localMusicFile).toLowerCase() || ".mp3",
								fileName: musicFileName,
							},
						],
						{ signal: taskAbort.signal },
					).catch(() => null);
					if (fallbackMusicHost?.urls?.[0]) {
						musicUrl = fallbackMusicHost.urls[0];
						cleanupMusicUpload =
							fallbackMusicHost.stop || (async () => {});
					}
				}
			}
		}

		if (isTaskCancelled() || taskAbort.signal.aborted) return;

		const remoteMedia = requiresRemoteHttpsMedia
			? await verifyHermesRemoteMedia({
					sourceUrl: hostedSourceUrl,
					...(hostedClipUrls.length > 1
						? { sourceUrls: hostedClipUrls }
						: {}),
					supportUrl: hostedSupportUrl,
					supportKind,
					requiresSupport: Boolean(supportAsset),
					voiceoverUrl,
					musicUrl,
				})
			: undefined;

		updateProgress(
			"editing",
			clipAssets.length > 1
				? `Hermes + Picsart compilando ${clipAssets.length} vídeos em 1 único Reel…`
				: "Hermes + Picsart compondo cenas, trilha e estilo da marca na VPS…",
			"submitted",
		);

		const briefing = buildHermesBriefing({
			task,
			sourceAsset,
			clipAssets,
			supportAsset,
			hostedSourceUrl,
			hostedClipUrls,
			hostedSupportUrl,
			voiceoverUrl,
			voiceoverScript: voiceover?.scriptText || "",
			musicUrl,
			outputMp4Path: tempOutputMp4,
			settings,
			editingGuide,
			skillsDir: picsartSkillsRoot(),
			picsartMcpUrl,
			maxCredits,
			remoteRuntime,
		});

		const onExportUrl = (exportUrl) => {
			if (isTaskCancelled() || taskAbort.signal.aborted) return;
			const inputUrls = [...hostedClipUrls, hostedSupportUrl, voiceoverUrl, musicUrl];
			if (inputUrls.includes(exportUrl)) throw new Error("O Hermes retornou mídia de entrada em vez da exportação do Picsart.");
			if (saveHermesExportUrl(taskId, exportUrl, voiceover?.tempMp3Path)) {
				updateProgress("rendering", "Exportação do Picsart recebida. Baixando o MP4…", "result");
			}
		};
		return endpointUrl
			? await runViaHermesHttp({
					endpointUrl,
					model: settings.hermesModel || process.env.HERMES_MODEL || "",
					briefing,
					outputMp4Path: tempOutputMp4,
					sourceFile: sourceAsset.file,
					remoteMedia,
					task,
					maxCredits,
					picsartAuth,
					picsartMcpUrl,
					signal: taskAbort.signal,
					onExportUrl,
				})
			: await runViaHermesCli({
					cliBin,
					binding,
					remoteMedia,
					briefing,
					outputMp4Path: tempOutputMp4,
					workDir,
					picsartAuth,
					picsartMcpUrl,
					signal: taskAbort.signal,
					onExportUrl,
					onSpawnChild: (killer) => {
						activeRecord.killChild = killer;
					},
				});
	}

	try {
		let outcome;
		if (recovered) {
			voiceover = recovered.voiceover ? { tempMp3Path: recovered.voiceover } : null;
			if (recovered.video) {
				fs.copyFileSync(recovered.video, tempOutputMp4);
			} else {
				await downloadHermesExport(recovered.exportUrl, tempOutputMp4, taskAbort.signal, true);
				saveHermesResult(taskId, tempOutputMp4, recovered.voiceover);
			}
			outcome = { summary: "Exportação do Picsart recuperada e validada na VPS." };
		} else {
			outcome = await requestExternalEdit();
			if (isTaskCancelled() || taskAbort.signal.aborted) return;
			saveHermesResult(taskId, tempOutputMp4, voiceover?.tempMp3Path);
		}

		updateProgress(
			"rendering",
			"Finalizando mixagem e validando perfil Reels Full HD…",
			"result",
		);

		const voiceoverMux = voiceover?.tempMp3Path
			? await ensureVoiceoverMuxedOnExport({
					outputMp4Path: tempOutputMp4,
					tempMp3Path: voiceover.tempMp3Path,
					task,
					tempDir: workDir,
				})
			: { muxed: false };

		const prePass = await ensureReelsAndSoundtrackWithFfmpeg({
			inputMp4: tempOutputMp4,
			tempDir: workDir,
			sourceAsset,
			clipAssets,
			task,
		});

		let mediaInfo;
		try {
			mediaInfo = await probeMedia(tempOutputMp4, "export");
		} catch (probeErr) {
			const msg = probeErr instanceof Error ? probeErr.message : "";
			const retried = await ensureReelsAndSoundtrackWithFfmpeg({
				inputMp4: tempOutputMp4,
				tempDir: workDir,
				sourceAsset,
				clipAssets,
				task,
				forceNormalize: true,
				forceFps30: /quadros|FPS/i.test(msg),
			});
			if (!retried.applied) throw probeErr;
			mediaInfo = await probeMedia(tempOutputMp4, "export");
		}

		if (isTaskCancelled() || taskAbort.signal.aborted) return;

		const mediaDir = path.join(dataRoot(), "media");
		fs.mkdirSync(mediaDir, { recursive: true });
		const exportId = randomUUID();
		const finalFile = path.join(mediaDir, `${exportId}.mp4`);
		fs.copyFileSync(tempOutputMp4, finalFile);
		const bytes = fs.statSync(finalFile).size;
		const cleanBaseName = sourceAsset.name.replace(/\.[^.]+$/, "");
		const summaryParts = [outcome.summary];
		if (voiceoverMux.muxed) {
			summaryParts.push("Locução IA mixada automaticamente no vídeo final.");
		}
		if (prePass.addedSoundtrack) {
			summaryParts.push("Trilha/fundo sonoro sincronizado automaticamente.");
		}
		const summaryMessage = summaryParts.join(" ");

		let savedToReview = false;
		changeWorkspace((ws) => {
			const current = ws.tasks.find((item) => item.id === taskId);
			if (!current || current.status !== "editing") return;
			ws.assets.push({
				id: exportId,
				name: `${cleanBaseName}-picsart.mp4`,
				kind: "export",
				mimeType: "video/mp4",
				bytes,
				projectId: task.projectId || `hermes-${task.id}`,
				file: finalFile,
				createdAt: new Date().toISOString(),
				media: mediaInfo,
			});
			current.status = "review";
			current.stage = "done";
			current.exportAssetId = exportId;
			current.message = summaryMessage;
			current.updatedAt = new Date().toISOString();
			savedToReview = true;
		});
		if (!savedToReview) {
			try {
				fs.unlinkSync(finalFile);
			} catch {
				// Limpa arquivo órfão caso a task tenha sido cancelada no último instante.
			}
		} else {
			try {
				clearHermesResult(taskId);
			} catch {
				console.warn("Estúdio: não foi possível limpar a cópia de recuperação do Hermes.");
			}
		}
	} catch (error) {
		changeWorkspace((ws) => {
			const current = ws.tasks.find((item) => item.id === taskId);
			if (!current || current.status === "cancelled") return;
			if (current.status === "editing") {
				current.status = "failed";
				current.updatedAt = new Date().toISOString();
				current.message =
					error instanceof Error
						? error.message
						: "Falha ao processar vídeo no Hermes + Picsart.";
			}
		});
	} finally {
		runnerState.activeTasks.delete(activeTaskKey(activeOrg, taskId));
		clearInterval(heartbeatTimer);
		await mediaHost?.stop?.().catch(() => {});
		await voiceover?.cleanup?.().catch(() => {});
		await cleanupMusicUpload().catch(() => {});
		try {
			fs.rmSync(workDir, { recursive: true, force: true });
		} catch {
			// Ignora falha de limpeza temporária.
		}
	}
}

export function recoverOrphanHermesTasks() {
	try {
		fs.mkdirSync(baseDataRoot(), { recursive: true });
		for (const orgId of listKnownOrgIds()) {
			runWithEstudioContext({ orgId }, () => {
				if (
					!readWorkspace().tasks.some(
						(t) => t.engine === "hermes_picsart" && t.status === "editing",
					)
				) {
					return;
				}
				changeWorkspace((ws) => {
					for (const task of ws.tasks) {
						if (task.engine === "hermes_picsart" && task.status === "editing") {
							const result = readHermesResult(task.id);
							const canRestart = task.hermesRunPhase === "preparing";
							task.status = result || canRestart ? "queued" : "failed";
							if (result) task.hermesRunPhase = "result";
							else if (!canRestart) task.hermesRunPhase = "submitted";
							task.stage = result ? "rendering" : canRestart ? "queued" : task.stage;
							task.lease = "";
							task.updatedAt = new Date().toISOString();
							task.message = result
								? "Retomando a finalização do MP4 salvo, sem disparar outra edição."
								: canRestart
									? "Retomando a preparação antes do envio ao Hermes."
									: "O servidor reiniciou durante o trabalho externo. Confira o projeto no Picsart antes de pedir uma nova edição.";
						}
					}
				});
			});
		}
	} catch {
		// Ignora erro caso diretório inicial ainda não exista.
	}
}

export async function hermesPicsartTick() {
	fs.mkdirSync(baseDataRoot(), { recursive: true });
	const orgIds = listKnownOrgIds();
	await Promise.all(
		orgIds.map(async (orgId) => {
			const orgKey = orgId || "__default__";
			if (runnerState.busyOrgs.has(orgKey)) return;
			runnerState.busyOrgs.add(orgKey);
			try {
				await runWithEstudioContext({ orgId }, async () => {
					const settings = readSettings();
					if (settings.hermesEnabled === false) return;
					const nextTask = readWorkspace().tasks.find(
						(t) => t.status === "queued" && t.engine === "hermes_picsart",
					);
					if (nextTask) {
						await processHermesTask(nextTask.id);
					}
				});
			} finally {
				runnerState.busyOrgs.delete(orgKey);
			}
		}),
	);
}

export function startHermesPicsartRunner() {
	if (runnerState.active) return;
	runnerState.active = true;
	recoverOrphanHermesTasks();
	runnerState.timer = setInterval(() => {
		void hermesPicsartTick().catch(() => {});
	}, 4000);
	runnerState.timer.unref?.();
	void hermesPicsartTick().catch(() => {});
}
