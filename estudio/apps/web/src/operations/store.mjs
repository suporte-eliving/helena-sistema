// Node platform adapter: private local persistence, encryption and legacy migration.
import fs from "node:fs";
import path from "node:path";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import {
	changeDocument,
	countDocuments,
	deleteDocument,
	getDocument,
	setDocument,
	sqliteStatus,
} from "./sqlite-store.mjs";
import {
	currentEstudioContext,
	currentOrgId,
	normalizeOrgId,
} from "./request-context.mjs";

export function repoRoot() {
	if (process.env.AI_EDITA_REPO_ROOT) {
		return path.resolve(process.env.AI_EDITA_REPO_ROOT);
	}
	const cwd = process.cwd();
	return cwd.replaceAll("\\", "/").endsWith("/apps/web")
		? path.resolve(cwd, "../..")
		: cwd;
}
export function baseDataRoot() {
	if (process.env.AI_EDITA_DATA_DIR) return process.env.AI_EDITA_DATA_DIR;
	const legacyDot = path.join(repoRoot(), ".ai-edita");
	const defaultDot = path.join(repoRoot(), ".estudio-data");
	return fs.existsSync(legacyDot) ? legacyDot : defaultDot;
}
export function dataRoot() {
	const orgId = currentOrgId();
	if (orgId) return path.join(baseDataRoot(), "orgs", orgId);
	return baseDataRoot();
}
export function listKnownOrgIds() {
	const base = baseDataRoot();
	const orgsDir = path.join(base, "orgs");
	const found = [];
	if (fs.existsSync(base)) found.push("");
	if (fs.existsSync(orgsDir)) {
		for (const entry of fs.readdirSync(orgsDir, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const clean = normalizeOrgId(entry.name);
			if (clean) found.push(clean);
		}
	}
	return [...new Set(found)];
}
export function legacyRoot() {
	return (
		process.env.AI_EDITA_LEGACY_ROOT ||
		path.join(process.env.LOCALAPPDATA || "", "Ai Edita", "app")
	);
}
function readJson(file, fallback) {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch (error) {
		if (error.code === "ENOENT") return fallback;
		throw new Error(
			"Não foi possível ler o armazenamento local. Preserve o arquivo para recuperação.",
		);
	}
}
export function atomicJson(file, value) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const temp = file + "." + randomBytes(8).toString("hex") + ".tmp";
	fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
	fs.renameSync(temp, file);
}
function masterKey() {
	const file = path.join(dataRoot(), "vault.key");
	fs.mkdirSync(dataRoot(), { recursive: true });
	if (!fs.existsSync(file)) {
		try {
			fs.writeFileSync(file, randomBytes(32), { flag: "wx", mode: 0o600 });
		} catch (error) {
			if (error.code !== "EEXIST") throw error;
		}
	}
	const value = fs.readFileSync(file);
	if (value.length !== 32)
		throw new Error("Chave do cofre inválida. Não remova o arquivo.");
	return value;
}
export function vault() {
	const envelope = readJson(path.join(dataRoot(), "vault.json"), null);
	if (!envelope) return { accounts: {}, mcpToken: "" };
	const cipher = createDecipheriv(
		"aes-256-gcm",
		masterKey(),
		Buffer.from(envelope.iv, "base64"),
	);
	cipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
	// Installs from before the app stopped using OpenAI still hold a key: it is
	// dropped here, so the next save removes it from disk.
	const { openaiKey: _retired, ...secrets } = JSON.parse(
		Buffer.concat([
			cipher.update(Buffer.from(envelope.data, "base64")),
			cipher.final(),
		]).toString("utf8"),
	);
	return secrets;
}
export function saveVault(value) {
	const iv = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", masterKey(), iv);
	const data = Buffer.concat([
		cipher.update(JSON.stringify(value)),
		cipher.final(),
	]);
	atomicJson(path.join(dataRoot(), "vault.json"), {
		iv: iv.toString("base64"),
		tag: cipher.getAuthTag().toString("base64"),
		data: data.toString("base64"),
	});
}
function defaultSettings() {
	const ctx = currentEstudioContext();
	const brandAccent = ctx.accentHex || "#0284c7";
	const brandName = ctx.orgName || "Estúdio de Conteúdo";
	const rawLogo = (ctx.logoUrl || "").trim();
	const normalizedLogo = rawLogo.startsWith(
		"/api/v1/estudio/ui/api/workspace/branding?",
	)
		? rawLogo.slice("/api/v1/estudio/ui".length)
		: rawLogo;
	const brandLogo =
		normalizedLogo.startsWith("https://") ||
		normalizedLogo.startsWith("/api/workspace/branding?")
			? normalizedLogo
			: "";
	return {
		revision: 0,
		allowEdits: true,
		shareFramesWithAgents: true,
		autoConnect: true,
		schedulerEnabled: true,
		timeZone: "America/Sao_Paulo",
		dailyLimit: 4,
		postingSlots: ["08:00", "12:30", "18:30", "21:00"],
		exportFolder: "",
		apiVersion: "v25.0",
		cloudflaredPath: "",
		legacyImported: false,
		defaultEditEngine: "local_vps",
		localVpsAutoDispatch: true,
		localVpsProvider: "claude",
		hermesEnabled: true,
		hermesEndpointUrl: process.env.HERMES_API_URL || "",
		hermesCommand: process.env.HERMES_CLI_COMMAND || "hermes",
		hermesModel: process.env.HERMES_MODEL || "",
		picsartMcpUrl:
			process.env.PICSART_MCP_URL || "https://api.picsart.com/gen-ai/mcp",
		picsartMaxCreditsPerVideo: 0,
		appearance: {
			productName: brandName,
			logoLight: brandLogo,
			logoDark: brandLogo,
			appIcon: brandLogo,
			primaryColor: ctx.accentHex ? brandAccent : "#b9f443",
			accentColor: ctx.accentHex ? brandAccent : "#86b733",
			gradientStyle: "rich",
			customGradientColors: ctx.accentHex
				? [brandAccent, brandAccent, "#38bdf8"]
				: ["#557d1e", "#b9f443", "#dcff9c"],
			borderRadius: 12,
			defaultTheme: "dark",
			fontFamily: "DM Sans",
			customFontUrl: "",
			baseFontSize: 16,
		},
	};
}

export function readSettings() {
	const defaults = defaultSettings();
	// Settings saved by older versions carry OpenAI fields that no longer exist.
	const {
		model: _model,
		shareWithOpenAI: _context,
		shareAudioWithOpenAI: _audio,
		...saved
	} =
		getDocument({
			root: dataRoot(),
			namespace: "app",
			key: "settings",
		}) || {};
	return {
		...defaults,
		...saved,
		appearance: {
			...defaults.appearance,
			...(saved.appearance || {}),
		},
	};
}
export function saveSettings(value) {
	setDocument({
		root: dataRoot(),
		namespace: "app",
		key: "settings",
		value,
	});
}
function defaultWorkspace() {
	return {
		accounts: [],
		assets: [],
		tasks: [],
		publications: [],
		proposals: [],
		socialPublications: [],
	};
}

export function readWorkspace() {
	const saved =
		getDocument({
			root: dataRoot(),
			namespace: "app",
			key: "workspace",
		}) || {};
	return {
		...defaultWorkspace(),
		...saved,
		socialPublications: Array.isArray(saved.socialPublications)
			? saved.socialPublications
			: [],
	};
}
export function changeWorkspace(change) {
	return changeDocument({
		root: dataRoot(),
		namespace: "app",
		key: "workspace",
		fallback: defaultWorkspace,
		change,
	});
}
export function readInsights(accountId) {
	return getDocument({
		root: dataRoot(),
		namespace: "insights",
		key: accountId,
	});
}
export function saveInsights(accountId, value) {
	setDocument({
		root: dataRoot(),
		namespace: "insights",
		key: accountId,
		value,
	});
}
export function deleteInsights(accountId) {
	deleteDocument({
		root: dataRoot(),
		namespace: "insights",
		key: accountId,
	});
}
export function localDatabaseStatus() {
	return sqliteStatus({ root: dataRoot() });
}
export function mediaHostPath() {
	const configured = readSettings().cloudflaredPath;
	const candidates = [
		configured,
		process.env.AI_EDITA_CLOUDFLARED_PATH,
		path.join(
			legacyRoot(),
			"bin",
			process.platform === "win32" ? "cloudflared.exe" : "cloudflared",
		),
	];
	return (
		candidates.find((candidate) => candidate && fs.existsSync(candidate)) || ""
	);
}
export function publicMediaBaseUrl() {
	const raw = (process.env.ESTUDIO_PUBLIC_MEDIA_BASE_URL || "").trim();
	if (raw.startsWith("https://")) {
		const base = raw.replace(/\/+$/, "");
		// Existing installations may still set the old ERP prefix.
		return base.endsWith("/api/v1/estudio") ? `${base}/public-media` : base;
	}
	const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "").trim();
	if (appUrl.startsWith("https://")) {
		return `${appUrl.replace(/\/+$/, "")}/api/v1/estudio/public-media`;
	}
	return "";
}
export function publicSettings() {
	const { cloudflaredPath: _secretPath, ...settings } = readSettings();
	const secrets = vault();
	return {
		...settings,
		hasMediaHost: Boolean(
			publicMediaBaseUrl() ||
				(process.env.NEXT_PUBLIC_APP_URL || "").startsWith("https://") ||
				mediaHostPath(),
		),
		hasPicsartAuth: Boolean(
			secrets.picsartAuthToken || process.env.PICSART_OAUTH_TOKEN,
		),
		hasHermesApiKey: Boolean(
			secrets.hermesApiKey || process.env.HERMES_API_KEY,
		),
	};
}
export function safeWorkspace() {
	// threads: conversations of the assistant older versions had; no longer shown.
	const { threads: _threads, ...state } = readWorkspace(),
		secrets = vault();
	return {
		...state,
		editorProjectCount: countDocuments({
			root: dataRoot(),
			namespace: "projects",
		}),
		assets: state.assets.map(({ file: _file, ...asset }) => asset),
		tasks: state.tasks.map(({ lease: _lease, ...task }) => task),
		accounts: state.accounts.map((account) => ({
			...account,
			hasToken: Boolean(secrets.accounts[account.id]),
		})),
		settings: publicSettings(),
	};
}
export function importLegacySettings() {
	const file = path.join(legacyRoot(), ".env");
	if (!fs.existsSync(file))
		throw new Error("Configuração anterior não encontrada neste computador.");
	const entries = {};
	for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
		const match = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
		if (match) entries[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
	}
	const secrets = vault(),
		settings = readSettings();
	settings.exportFolder ||= entries.EXPORT_FOLDER || "";
	settings.cloudflaredPath ||= entries.CLOUDFLARED_PATH || "";
	if (entries.POSTING_TIME_ZONE) {
		try {
			new Intl.DateTimeFormat("en", { timeZone: entries.POSTING_TIME_ZONE });
			settings.timeZone = entries.POSTING_TIME_ZONE;
		} catch {}
	}
	const slots = (entries.POSTING_SLOTS || "")
		.split(",")
		.map((s) => s.trim())
		.filter((s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s));
	if (slots.length) settings.postingSlots = [...new Set(slots)].slice(0, 25);
	const daily = Number(entries.DAILY_POST_LIMIT);
	if (Number.isInteger(daily) && daily >= 1 && daily <= 25)
		settings.dailyLimit = daily;
	if (/^v\d+\.\d+$/.test(entries.META_API_VERSION || ""))
		settings.apiVersion = entries.META_API_VERSION;
	if (
		entries.IG_USER_ID &&
		entries.IG_ACCESS_TOKEN &&
		/^\d+$/.test(entries.IG_USER_ID)
	) {
		const id = "ig-" + entries.IG_USER_ID;
		if (!secrets.accounts[id]) secrets.accounts[id] = entries.IG_ACCESS_TOKEN;
		changeWorkspace((state) => {
			if (!state.accounts.some((a) => a.id === id))
				state.accounts.push({
					id,
					igUserId: entries.IG_USER_ID,
					username: "Conta importada",
					loginType: "instagram",
					status: "unverified",
				});
		});
	}
	settings.legacyImported = true;
	settings.revision += 1;
	saveVault(secrets);
	saveSettings(settings);
	// Never migrate the old queue: both schedulers might publish the same media.
	return publicSettings();
}
