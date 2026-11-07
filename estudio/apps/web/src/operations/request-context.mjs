import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, timingSafeEqual } from "node:crypto";

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const globalHolder = globalThis;
const storage = (globalHolder.__estudioRequestContextStorage ??=
	new AsyncLocalStorage());

export function normalizeOrgId(raw) {
	if (typeof raw !== "string") return "";
	const trimmed = raw.trim().toLowerCase();
	return UUID_RE.test(trimmed) ? trimmed : "";
}

export function enterEstudioContext(context) {
	const clean = {
		orgId: normalizeOrgId(context?.orgId),
		orgName:
			typeof context?.orgName === "string"
				? context.orgName.trim().slice(0, 60)
				: "",
		accentHex:
			typeof context?.accentHex === "string" &&
			HEX_COLOR_RE.test(context.accentHex.trim())
				? context.accentHex.trim().toLowerCase()
				: "",
		logoUrl:
			typeof context?.logoUrl === "string"
				? context.logoUrl.trim().slice(0, 500)
				: "",
		userId:
			typeof context?.userId === "string" && UUID_RE.test(context.userId.trim())
				? context.userId.trim().toLowerCase()
				: "",
		role:
			typeof context?.role === "string" ? context.role.trim().slice(0, 32) : "",
		viaProxy: Boolean(context?.viaProxy),
	};
	storage.enterWith(clean);
	return clean;
}

export function runWithEstudioContext(context, fn) {
	const clean = {
		orgId: normalizeOrgId(context?.orgId),
		orgName:
			typeof context?.orgName === "string"
				? context.orgName.trim().slice(0, 60)
				: "",
		accentHex:
			typeof context?.accentHex === "string" &&
			HEX_COLOR_RE.test(context.accentHex.trim())
				? context.accentHex.trim().toLowerCase()
				: "",
		logoUrl:
			typeof context?.logoUrl === "string"
				? context.logoUrl.trim().slice(0, 500)
				: "",
		userId:
			typeof context?.userId === "string" && UUID_RE.test(context.userId.trim())
				? context.userId.trim().toLowerCase()
				: "",
		role:
			typeof context?.role === "string" ? context.role.trim().slice(0, 32) : "",
		viaProxy: Boolean(context?.viaProxy),
	};
	return storage.run(clean, fn);
}

export function currentEstudioContext() {
	const store = storage.getStore();
	if (store) return store;
	const envOrg = normalizeOrgId(process.env.AI_EDITA_ORG_ID || "");
	return {
		orgId: envOrg,
		orgName: "",
		accentHex: "",
		logoUrl: "",
		userId: "",
		role: "",
		viaProxy: false,
	};
}

export function currentOrgId() {
	return currentEstudioContext().orgId;
}

export function proxySharedSecret() {
	return (
		process.env.ESTUDIO_PROXY_SECRET ||
		process.env.INTERNAL_SECRET ||
		""
	).trim();
}

export function computeProxySignature({
	secret,
	timestamp,
	orgId,
	userId = "",
	role = "",
}) {
	return createHmac("sha256", secret)
		.update(`v1:${timestamp}:${orgId}:${userId}:${role}`)
		.digest("hex");
}

export function verifyProxyHeaders(headers, nowMs = Date.now()) {
	const sig = headers.get("x-estudio-proxy-sig") || "";
	if (!sig) return null;
	const secret = proxySharedSecret();
	if (!secret || secret.length < 16) return { ok: false, reason: "no_secret" };

	const timestamp = headers.get("x-estudio-proxy-ts") || "";
	const tsNum = Number(timestamp);
	if (!Number.isFinite(tsNum) || Math.abs(nowMs - tsNum) > 5 * 60_000) {
		return { ok: false, reason: "expired" };
	}

	const orgId = normalizeOrgId(headers.get("x-estudio-org-id") || "");
	if (!orgId) return { ok: false, reason: "invalid_org" };

	const userId = (headers.get("x-estudio-user-id") || "").trim().toLowerCase();
	const role = (headers.get("x-estudio-role") || "").trim();
	const expected = computeProxySignature({
		secret,
		timestamp,
		orgId,
		userId,
		role,
	});

	const left = Buffer.from(sig, "utf8");
	const right = Buffer.from(expected, "utf8");
	if (left.length !== right.length || !timingSafeEqual(left, right)) {
		return { ok: false, reason: "bad_signature" };
	}

	const decodeHeader = (value) => {
		if (!value) return "";
		try {
			return decodeURIComponent(value);
		} catch {
			return "";
		}
	};

	return {
		ok: true,
		context: {
			orgId,
			userId,
			role,
			orgName: decodeHeader(headers.get("x-estudio-org-name")),
			accentHex: decodeHeader(headers.get("x-estudio-accent-hex")),
			logoUrl: decodeHeader(headers.get("x-estudio-logo-url")),
			viaProxy: true,
		},
	};
}

export function verifyMcpBridgeHeaders(headers, nowMs = Date.now()) {
	const sig = headers.get("x-estudio-mcp-sig") || "";
	if (!sig) return null;
	const secret = proxySharedSecret();
	if (!secret || secret.length < 16) return { ok: false, reason: "no_secret" };

	const timestamp = headers.get("x-estudio-mcp-ts") || "";
	const tsNum = Number(timestamp);
	if (!Number.isFinite(tsNum) || Math.abs(nowMs - tsNum) > 5 * 60_000) {
		return { ok: false, reason: "expired" };
	}

	const expected = createHmac("sha256", secret)
		.update(`mcp-bridge:v1:${timestamp}`)
		.digest("hex");
	const left = Buffer.from(sig, "utf8");
	const right = Buffer.from(expected, "utf8");
	if (left.length !== right.length || !timingSafeEqual(left, right)) {
		return { ok: false, reason: "bad_signature" };
	}
	return { ok: true };
}


