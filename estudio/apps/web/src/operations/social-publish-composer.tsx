"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { create } from "zustand";
import {
	AlertTriangle,
	CalendarClock,
	Check,
	CircleCheckBig,
	ExternalLink,
	Image as ImageIcon,
	LoaderCircle,
	MessageCircle,
	Plus,
	RefreshCw,
	Scissors,
	Search,
	Send,
	Sparkles,
	Upload,
} from "lucide-react";
import {
	assetUrl,
	canSendToWhatsapp,
	crmAiPost,
	requestWhatsappSend,
	uploadAsset,
	useWorkspace,
	workspaceRequest,
} from "./client";
import { TaskThumbnail } from "./task-card";
import { avisoDeEnvioWhatsapp } from "./aviso-de-envio-whatsapp";
import type {
	ContentAsset,
	PicsartSocialPlatform,
	PicsartSocialPublishRecord,
	WorkspaceSnapshot,
} from "./types";

export type SocialProviderKind = "picsart" | "maton" | "crm_social" | "whatsapp";

export type KnownSocialPlatform =
	| PicsartSocialPlatform
	| "linkedin"
	| "facebook"
	| "googlebusiness"
	| "pinterest"
	| "telegram"
	| "whatsapp";

export type UniversalSocialPlatform = KnownSocialPlatform | (string & {});

export interface UniversalSocialPlatformMeta {
	platform: UniversalSocialPlatform;
	shortLabel: string;
	label: string;
	subtitle: string;
	defaultProvider: SocialProviderKind;
	charLimit: number;
}

export const UNIVERSAL_SOCIAL_PLATFORMS: readonly UniversalSocialPlatformMeta[] = [
	{
		platform: "instagram",
		shortLabel: "IG",
		label: "Instagram",
		subtitle: "Reels, Feed e Story",
		defaultProvider: "picsart",
		charLimit: 2200,
	},
	{
		platform: "tiktok",
		shortLabel: "TT",
		label: "TikTok",
		subtitle: "Vídeos verticais e Fotos",
		defaultProvider: "picsart",
		charLimit: 2200,
	},
	{
		platform: "youtube",
		shortLabel: "YT",
		label: "YouTube Shorts",
		subtitle: "YouTube Shorts e Vídeos",
		defaultProvider: "picsart",
		charLimit: 5000,
	},
	{
		platform: "twitter",
		shortLabel: "X",
		label: "X (Twitter)",
		subtitle: "Vídeos, Imagens e Posts",
		defaultProvider: "picsart",
		charLimit: 280,
	},
	{
		platform: "threads",
		shortLabel: "TH",
		label: "Threads",
		subtitle: "Vídeos, Imagens e Posts",
		defaultProvider: "picsart",
		charLimit: 500,
	},
	{
		platform: "bluesky",
		shortLabel: "BS",
		label: "Bluesky",
		subtitle: "Vídeos, Imagens e Posts",
		defaultProvider: "picsart",
		charLimit: 300,
	},
	{
		platform: "linkedin",
		shortLabel: "IN",
		label: "LinkedIn",
		subtitle: "Perfil profissional e Páginas",
		defaultProvider: "maton",
		charLimit: 3000,
	},
	{
		platform: "facebook",
		shortLabel: "FB",
		label: "Facebook (Páginas)",
		subtitle: "Reels, Feed e Páginas comerciais",
		defaultProvider: "maton",
		charLimit: 2200,
	},
	{
		platform: "googlebusiness",
		shortLabel: "GBP",
		label: "Google Perfil da Empresa",
		subtitle: "Novidades e fichas verificadas",
		defaultProvider: "maton",
		charLimit: 1500,
	},
	{
		platform: "pinterest",
		shortLabel: "PIN",
		label: "Pinterest",
		subtitle: "Pins de vídeo e imagem",
		defaultProvider: "crm_social",
		charLimit: 500,
	},
	{
		platform: "telegram",
		shortLabel: "TG",
		label: "Telegram",
		subtitle: "Canais e grupos",
		defaultProvider: "maton",
		charLimit: 1024,
	},
	{
		platform: "whatsapp",
		shortLabel: "WA",
		label: "WhatsApp",
		subtitle: "Conversas do CRM",
		defaultProvider: "whatsapp",
		charLimit: 1024,
	},
];

export const PICSART_CONNECT_PLATFORMS = UNIVERSAL_SOCIAL_PLATFORMS.filter(
	(item) => item.defaultProvider === "picsart",
);

export const MATON_CONNECT_PLATFORMS = UNIVERSAL_SOCIAL_PLATFORMS.filter(
	(item) => item.defaultProvider === "maton",
);

export const QUICK_CONNECT_PLATFORMS = [
	...PICSART_CONNECT_PLATFORMS,
	...MATON_CONNECT_PLATFORMS,
];

export function getUniversalPlatformMeta(
	platform?: string | null,
): UniversalSocialPlatformMeta {
	const clean = (platform ?? "").trim().toLowerCase();
	const normalized =
		clean === "x"
			? "twitter"
			: clean === "google-business-profile" ||
				  clean === "google_business" ||
				  clean === "gbp"
				? "googlebusiness"
				: clean;
	const found = UNIVERSAL_SOCIAL_PLATFORMS.find(
		(item) => item.platform === normalized,
	);
	if (found) return found;
	const fallbackLabel = normalized || "rede";
	return {
		platform: fallbackLabel,
		shortLabel: fallbackLabel.slice(0, 3).toUpperCase(),
		label:
			fallbackLabel.charAt(0).toUpperCase() + fallbackLabel.slice(1),
		subtitle: "Canal conectado",
		defaultProvider: "crm_social",
		charLimit: 2200,
	};
}

export function getProviderBadgeLabel(provider?: string | null): string {
	const clean = (provider ?? "").trim().toLowerCase();
	if (clean === "maton") return "Maton";
	if (clean === "crm_social" || clean === "crm") return "Canais CRM";
	if (clean === "whatsapp") return "CRM";
	return "Picsart";
}

export function formatSocialHandleUniversal(
	username?: string | null,
	displayName?: string | null,
): string {
	const rawUser = (username ?? "").trim();
	const rawDisplay = (displayName ?? "").trim();
	if (rawUser) {
		if (rawUser.includes(" ") || rawUser.startsWith("http")) return rawUser;
		return `@${rawUser.replace(/^@+/, "")}`;
	}
	return rawDisplay;
}

export function cleanMediaTitle(rawName?: string | null): string {
	const base = (rawName ?? "")
		.replace(/\.[a-z0-9]{2,5}$/i, "")
		.replace(/[_-]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	return (base || "Conteúdo").slice(0, 100);
}

export function isImageAsset(asset?: ContentAsset | null): boolean {
	if (!asset) return false;
	const mime = (asset.mimeType || "").toLowerCase();
	if (mime.startsWith("image/")) return true;
	return /\.(png|jpe?g|webp)$/i.test(asset.name || "");
}

export function isVideoAsset(asset?: ContentAsset | null): boolean {
	if (!asset) return false;
	if (isImageAsset(asset)) return false;
	const mime = (asset.mimeType || "").toLowerCase();
	if (mime.startsWith("video/")) return true;
	return /\.(mp4|mov|webm|m4v)$/i.test(asset.name || "");
}

export function isPublishableAsset(asset?: ContentAsset | null): boolean {
	if (!asset || asset.kind === "brand") return false;
	return asset.kind === "export" || isVideoAsset(asset) || isImageAsset(asset);
}

export function readAssetDurationSec(asset?: ContentAsset | null): number | null {
	if (!asset) return null;
	const mediaDur = asset.media?.duration;
	if (typeof mediaDur === "number" && Number.isFinite(mediaDur) && mediaDur > 0) {
		return mediaDur;
	}
	const record = asset as unknown as Record<string, unknown>;
	const probe =
		record.probe && typeof record.probe === "object"
			? (record.probe as Record<string, unknown>)
			: null;
	if (
		probe &&
		typeof probe.duration === "number" &&
		Number.isFinite(probe.duration) &&
		probe.duration > 0
	) {
		return probe.duration;
	}
	return null;
}

/* ─── Fuso Horário Estrito da Empresa via Intl.DateTimeFormat ──────────────── */

export function resolveSafeTimeZone(timeZone?: string | null): string {
	const candidate = (timeZone ?? "").trim() || "America/Sao_Paulo";
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format(new Date(0));
		return candidate;
	} catch {
		return "America/Sao_Paulo";
	}
}

function getZonedCivilParts(epochMs: number, timeZone: string): {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	second: number;
} {
	const safeTz = resolveSafeTimeZone(timeZone);
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone: safeTz,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hourCycle: "h23",
	}).formatToParts(new Date(epochMs));

	const map: Record<string, string> = {};
	for (const part of parts) {
		if (part.type !== "literal") {
			map[part.type] = part.value;
		}
	}
	const rawHour = Number(map.hour ?? 0);
	return {
		year: Number(map.year ?? 1970),
		month: Number(map.month ?? 1),
		day: Number(map.day ?? 1),
		hour: rawHour === 24 ? 0 : rawHour,
		minute: Number(map.minute ?? 0),
		second: Number(map.second ?? 0),
	};
}

function getTimeZoneOffsetMs(utcMs: number, timeZone: string): number {
	const p = getZonedCivilParts(utcMs, timeZone);
	const asUtc = Date.UTC(
		p.year,
		p.month - 1,
		p.day,
		p.hour,
		p.minute,
		p.second,
	);
	return asUtc - utcMs;
}

/**
 * Converte uma string `YYYY-MM-DDTHH:mm` interpretada estritamente no fuso IANA
 * `timeZone` da organização para ISO-8601 UTC (`...Z`), sem depender do fuso do navegador.
 */
export function zonedLocalToUtcIso(
	datetimeLocal: string,
	timeZone?: string | null,
): string | null {
	const match =
		/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(
			datetimeLocal.trim(),
		);
	if (!match) return null;

	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const hour = Number(match[4]);
	const minute = Number(match[5]);
	const second = Number(match[6] ?? "0");

	if (
		month < 1 ||
		month > 12 ||
		day < 1 ||
		day > 31 ||
		hour < 0 ||
		hour > 23 ||
		minute < 0 ||
		minute > 59
	) {
		return null;
	}

	const safeTz = resolveSafeTimeZone(timeZone);
	const targetCivilUtc = Date.UTC(year, month - 1, day, hour, minute, second, 0);
	let guessUtc = targetCivilUtc - getTimeZoneOffsetMs(targetCivilUtc, safeTz);
	guessUtc = targetCivilUtc - getTimeZoneOffsetMs(guessUtc, safeTz);

	if (!Number.isFinite(guessUtc)) return null;
	return new Date(guessUtc).toISOString();
}

export function utcToZonedDatetimeLocal(
	epochMsOrIso: number | string,
	timeZone?: string | null,
): string {
	const ms =
		typeof epochMsOrIso === "number"
			? epochMsOrIso
			: new Date(epochMsOrIso).getTime();
	const validMs = Number.isFinite(ms) ? ms : Date.now();
	const p = getZonedCivilParts(validMs, resolveSafeTimeZone(timeZone));
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

export function zonedDateKey(
	epochMsOrIso: number | string,
	timeZone?: string | null,
): string {
	const ms =
		typeof epochMsOrIso === "number"
			? epochMsOrIso
			: new Date(epochMsOrIso).getTime();
	if (!Number.isFinite(ms)) return "";
	const p = getZonedCivilParts(ms, resolveSafeTimeZone(timeZone));
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export function nextSlotInTimeZone(
	slot: string,
	timeZone?: string | null,
	nowMs = Date.now(),
): string {
	const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(slot.trim());
	if (!match) return "";
	const hh = match[1];
	const mm = match[2];
	const safeTz = resolveSafeTimeZone(timeZone);
	const today = getZonedCivilParts(nowMs, safeTz);
	const pad = (n: number) => String(n).padStart(2, "0");

	const todayCandidate = `${today.year}-${pad(today.month)}-${pad(today.day)}T${hh}:${mm}`;
	const todayIso = zonedLocalToUtcIso(todayCandidate, safeTz);
	if (todayIso && new Date(todayIso).getTime() > nowMs + 2 * 60_000) {
		return todayCandidate;
	}

	const nextDayCivil = new Date(
		Date.UTC(today.year, today.month - 1, today.day + 1, 12, 0, 0),
	);
	return `${nextDayCivil.getUTCFullYear()}-${pad(nextDayCivil.getUTCMonth() + 1)}-${pad(nextDayCivil.getUTCDate())}T${hh}:${mm}`;
}

export function defaultScheduleInTimeZone(
	timeZone?: string | null,
	nowMs = Date.now(),
): string {
	const safeTz = resolveSafeTimeZone(timeZone);
	const plusOneHour = getZonedCivilParts(nowMs + 60 * 60_000, safeTz);
	const pad = (n: number) => String(n).padStart(2, "0");
	const rounded = `${plusOneHour.year}-${pad(plusOneHour.month)}-${pad(plusOneHour.day)}T${pad(plusOneHour.hour)}:00`;
	const roundedIso = zonedLocalToUtcIso(rounded, safeTz);
	if (roundedIso && new Date(roundedIso).getTime() >= nowMs + 5 * 60_000) {
		return rounded;
	}
	const plusTwoHours = getZonedCivilParts(nowMs + 2 * 60 * 60_000, safeTz);
	return `${plusTwoHours.year}-${pad(plusTwoHours.month)}-${pad(plusTwoHours.day)}T${pad(plusTwoHours.hour)}:00`;
}

/* ─── Snapshot Resiliente de Contas Sociais e Diagnósticos Maton ───────────── */

export interface UniversalSocialAccount {
	accountId: string;
	platform: UniversalSocialPlatform;
	username: string;
	displayName?: string;
	canPost: boolean;
	provider?: SocialProviderKind | (string & {});
	diagnostic?: string;
}

export interface MatonConnectionInfo {
	connectionId?: string;
	app: string;
	status: string;
	method: string;
	accountLabel?: string;
	diagnostic?: string;
}

export interface UniversalSocialSnapshot {
	canOpenMarketing?: boolean;
	checkedAt: string;
	picsartConnected: boolean;
	accounts: UniversalSocialAccount[];
	matonConnections: MatonConnectionInfo[];
}

function asRecord(val: unknown): Record<string, unknown> | null {
	return val && typeof val === "object" && !Array.isArray(val)
		? (val as Record<string, unknown>)
		: null;
}

export function normalizeSocialSnapshot(
	raw: unknown,
): UniversalSocialSnapshot | null {
	const root = asRecord(raw);
	if (!root) return null;
	const inner = asRecord(root.social) ?? root;
	if (!Array.isArray(inner.accounts) && !Array.isArray(inner.matonConnections)) {
		return null;
	}

	const accounts: UniversalSocialAccount[] = [];
	if (Array.isArray(inner.accounts)) {
		for (const item of inner.accounts) {
			const rec = asRecord(item);
			if (!rec) continue;
			const accountId = String(rec.accountId ?? rec.id ?? "").trim();
			const rawPlatform = String(rec.platform ?? "").trim();
			if (!accountId || !rawPlatform) continue;
			const meta = getUniversalPlatformMeta(rawPlatform);
			const acc: UniversalSocialAccount = {
				accountId,
				platform: meta.platform,
				username: String(rec.username ?? "").trim(),
				canPost: rec.canPost !== false,
				provider:
					typeof rec.provider === "string" && rec.provider.trim()
						? rec.provider.trim()
						: meta.defaultProvider,
			};
			if (typeof rec.displayName === "string" && rec.displayName.trim()) {
				acc.displayName = rec.displayName.trim();
			}
			if (typeof rec.diagnostic === "string" && rec.diagnostic.trim()) {
				acc.diagnostic = rec.diagnostic.trim();
			}
			accounts.push(acc);
		}
	}

	const matonConnections: MatonConnectionInfo[] = [];
	if (Array.isArray(inner.matonConnections)) {
		for (const item of inner.matonConnections) {
			const rec = asRecord(item);
			if (!rec) continue;
			const app = String(rec.app ?? "").trim();
			if (!app) continue;
			const conn: MatonConnectionInfo = {
				app,
				status: String(rec.status ?? "").trim(),
				method: String(rec.method ?? "").trim(),
			};
			if (typeof rec.connectionId === "string" && rec.connectionId.trim()) {
				conn.connectionId = rec.connectionId.trim();
			}
			if (typeof rec.accountLabel === "string" && rec.accountLabel.trim()) {
				conn.accountLabel = rec.accountLabel.trim();
			}
			if (typeof rec.diagnostic === "string" && rec.diagnostic.trim()) {
				conn.diagnostic = rec.diagnostic.trim();
			}
			matonConnections.push(conn);
		}
	}

	return {
		checkedAt:
			typeof inner.checkedAt === "string"
				? inner.checkedAt
				: new Date().toISOString(),
		picsartConnected: Boolean(inner.picsartConnected),
		canOpenMarketing: inner.canOpenMarketing === true,
		accounts,
		matonConnections,
	};
}

export function readWorkspaceSocialSnapshot(
	data?: WorkspaceSnapshot | null,
	override?: unknown,
): UniversalSocialSnapshot {
	const fromOverride = normalizeSocialSnapshot(override);
	if (fromOverride) return fromOverride;

	const dataRecord = asRecord(data);
	const fromSocialField = normalizeSocialSnapshot(dataRecord?.social);
	if (fromSocialField) return fromSocialField;

	const fromPicsartField = normalizeSocialSnapshot(data?.picsartSocial);
	if (fromPicsartField) return fromPicsartField;

	return {
		checkedAt: "",
		picsartConnected: false,
		accounts: [],
		matonConnections: [],
	};
}

export function matchMatonConnectionsForPlatform(
	matonConnections: readonly MatonConnectionInfo[],
	platform: UniversalSocialPlatform,
): MatonConnectionInfo[] {
	const target = platform.toLowerCase();
	return matonConnections.filter((conn) => {
		const app = conn.app.toLowerCase();
		if (target === "linkedin") return app.includes("linkedin");
		if (target === "facebook")
			return app.includes("facebook") || app === "fb_pages";
		if (target === "googlebusiness") {
			return (
				app.includes("googlebusiness") ||
				app.includes("google-business") ||
				app.includes("mybusiness") ||
				app === "gbp"
			);
		}
		if (target === "youtube") return app.includes("youtube");
		if (target === "instagram") return app.includes("instagram");
		if (target === "tiktok") return app.includes("tiktok");
		return app === target;
	});
}

export function formatFriendlySocialDiagnostic(
	platform: UniversalSocialPlatform,
	rawDiagnostic?: string | null,
	connectionStatus?: string | null,
): string | null {
	const raw = (rawDiagnostic ?? "").trim();
	const lower = raw.toLowerCase();
	if (!raw) {
		const st = (connectionStatus ?? "").trim().toUpperCase();
		if (st === "ACTIVE" || st === "CONNECTED") {
			if (platform === "googlebusiness") {
				return "Conta Google conectada — crie ou selecione uma ficha verificada para liberar publicações.";
			}
			if (platform === "youtube") {
				return "Conta Google conectada — crie um canal no YouTube Studio caso ainda não apareça como destino.";
			}
			if (platform === "facebook") {
				return "Conta autorizada — vincule uma Página comercial do Facebook para publicar.";
			}
		}
		return null;
	}
	if (
		lower.includes("channel") &&
		(lower.includes("youtube") || platform === "youtube") &&
		(lower.includes("no_") ||
			lower.includes("not_found") ||
			lower.includes("empty") ||
			lower.includes("sem canal"))
	) {
		return "Conta Google conectada — crie um canal no YouTube Studio para publicar.";
	}
	if (
		platform === "googlebusiness" &&
		(lower.includes("location") ||
			lower.includes("unverified") ||
			lower.includes("ficha") ||
			lower.includes("empty"))
	) {
		return "Conta Google conectada — crie ou selecione uma ficha verificada no Google Perfil da Empresa.";
	}
	if (
		platform === "facebook" &&
		(lower.includes("page") || lower.includes("empty"))
	) {
		return "Conta Facebook conectada — crie ou vincule uma Página para publicar.";
	}
	return raw;
}

export function openCrmSocialConnections(): void {
	if (typeof window === "undefined") return;
	const targetPath = "/app/connections?aba=sociais";
	try {
		if (window.top && window.top !== window.self) {
			window.top.location.assign(targetPath);
			return;
		}
	} catch {
		// Fallback seguro caso o navegador restrinja navegação top-level
	}
	window.open(targetPath, "_blank", "noopener,noreferrer");
}

/* ─── Hook Compartilhado Auto-Refresh Pós-OAuth (useSocialOAuthWatcher) ────── */

const OAUTH_WATCH_WINDOW_MS = 120_000;
const OAUTH_WATCH_INTERVAL_MS = 5_000;

interface SocialOAuthWatchState {
	awaitingOAuthUntil: number;
	watchingPlatform: string | null;
	lastSyncedAt: number;
	latestSnapshot: UniversalSocialSnapshot | null;
	syncInFlight: boolean;
	startWatching: (platform?: string | null) => void;
	stopWatching: () => void;
	setLatestSnapshot: (snap: UniversalSocialSnapshot | null) => void;
	setSyncInFlight: (busy: boolean) => void;
	markSynced: () => void;
}

const useOAuthWatchStore = create<SocialOAuthWatchState>((set) => ({
	awaitingOAuthUntil: 0,
	watchingPlatform: null,
	lastSyncedAt: 0,
	latestSnapshot: null,
	syncInFlight: false,
	startWatching: (platform = null) =>
		set({
			awaitingOAuthUntil: Date.now() + OAUTH_WATCH_WINDOW_MS,
			watchingPlatform: platform ?? null,
		}),
	stopWatching: () =>
		set({
			awaitingOAuthUntil: 0,
			watchingPlatform: null,
		}),
	setLatestSnapshot: (latestSnapshot) => set({ latestSnapshot }),
	setSyncInFlight: (syncInFlight) => set({ syncInFlight }),
	markSynced: () => set({ lastSyncedAt: Date.now() }),
}));

export function useSocialOAuthWatcher(options?: {
	onSynced?: (snapshot: UniversalSocialSnapshot) => void;
}) {
	const awaitingOAuthUntil = useOAuthWatchStore((s) => s.awaitingOAuthUntil);
	const watchingPlatform = useOAuthWatchStore((s) => s.watchingPlatform);
	const latestSnapshot = useOAuthWatchStore((s) => s.latestSnapshot);
	const syncInFlight = useOAuthWatchStore((s) => s.syncInFlight);
	const startWatching = useOAuthWatchStore((s) => s.startWatching);
	const stopWatching = useOAuthWatchStore((s) => s.stopWatching);

	const onSyncedRef = useRef(options?.onSynced);
	onSyncedRef.current = options?.onSynced;

	const [nowTick, setNowTick] = useState(() => Date.now());
	const isWatching = awaitingOAuthUntil > nowTick;

	const triggerSyncNow = useCallback(async (force = true) => {
		const state = useOAuthWatchStore.getState();
		if (state.syncInFlight) return state.latestSnapshot;
		if (!force && Date.now() - state.lastSyncedAt < 2_000) {
			return state.latestSnapshot;
		}
		const prevAccountsCount =
			useWorkspace.getState().data?.picsartSocial?.accounts.length ??
			state.latestSnapshot?.accounts.length ??
			0;

		state.setSyncInFlight(true);
		try {
			const raw = await workspaceRequest({
				action: "social_accounts",
				force: true,
			});
			const normalized = normalizeSocialSnapshot(raw);
			if (normalized) {
				useOAuthWatchStore.getState().setLatestSnapshot(normalized);
				onSyncedRef.current?.(normalized);
			}
			useOAuthWatchStore.getState().markSynced();
			await useWorkspace.getState().refresh();

			if (normalized) {
				const watchPlat = useOAuthWatchStore.getState().watchingPlatform;
				const connectedWatched = watchPlat
					? normalized.accounts.some(
							(acc) => acc.platform === watchPlat && acc.canPost,
						)
					: normalized.accounts.length > prevAccountsCount;
				if (
					connectedWatched &&
					normalized.accounts.length > prevAccountsCount
				) {
					useOAuthWatchStore.getState().stopWatching();
				}
			}
			return normalized;
		} catch {
			return null;
		} finally {
			useOAuthWatchStore.getState().setSyncInFlight(false);
		}
	}, []);

	useEffect(() => {
		if (!awaitingOAuthUntil || awaitingOAuthUntil <= Date.now()) return;
		setNowTick(Date.now());

		const checkAndPoll = () => {
			const now = Date.now();
			setNowTick(now);
			if (now >= awaitingOAuthUntil) {
				useOAuthWatchStore.getState().stopWatching();
				return;
			}
			void triggerSyncNow(false);
		};

		const onFocus = () => {
			if (Date.now() < awaitingOAuthUntil) {
				void triggerSyncNow(true);
			}
		};
		const onVisibility = () => {
			if (
				document.visibilityState === "visible" &&
				Date.now() < awaitingOAuthUntil
			) {
				void triggerSyncNow(true);
			}
		};

		window.addEventListener("focus", onFocus);
		document.addEventListener("visibilitychange", onVisibility);
		const timer = window.setInterval(checkAndPoll, OAUTH_WATCH_INTERVAL_MS);

		return () => {
			window.removeEventListener("focus", onFocus);
			document.removeEventListener("visibilitychange", onVisibility);
			window.clearInterval(timer);
		};
	}, [awaitingOAuthUntil, triggerSyncNow]);

	return {
		isWatching,
		awaitingOAuthUntil,
		watchingPlatform,
		syncing: syncInFlight,
		latestSnapshot,
		startWatching,
		stopWatching,
		triggerSyncNow,
	};
}

/* ─── Regras Reais do TikTok (picsart_social_tiktok_options) ──────────────── */

const TIKTOK_PRIVACY_LABELS: Record<string, string> = {
	PUBLIC_TO_EVERYONE: "Público",
	MUTUAL_FOLLOW_FRIENDS: "Amigos (seguidores mútuos)",
	FOLLOWER_OF_CREATOR: "Seguidores",
	SELF_ONLY: "Somente eu (privado)",
};

const DEFAULT_TIKTOK_PRIVACY_OPTIONS: Array<{ value: string; label: string }> = [
	{ value: "PUBLIC_TO_EVERYONE", label: "Público" },
	{ value: "MUTUAL_FOLLOW_FRIENDS", label: "Amigos (seguidores mútuos)" },
	{ value: "SELF_ONLY", label: "Somente eu (privado)" },
];

export interface TikTokCreatorRules {
	privacyLevels: Array<{ value: string; label: string }>;
	privacyOptions: Array<{ value: string; label: string }>;
	interactionSettings: {
		comment: boolean;
		duet: boolean;
		stitch: boolean;
	};
	commentDisabled: boolean;
	duetDisabled: boolean;
	stitchDisabled: boolean;
	maxVideoDurationSec: number | null;
	canPostMore: boolean;
}

export function extractTikTokCreatorRules(
	rawOptions?: Record<string, unknown> | null,
): TikTokCreatorRules {
	const root = asRecord(rawOptions);
	const nestedData = asRecord(root?.data);
	const creatorInfo =
		asRecord(root?.creator_info) ??
		asRecord(nestedData?.creator_info) ??
		nestedData ??
		root;

	const rawLevels =
		root?.privacyLevels ??
		creatorInfo?.privacyLevels ??
		root?.privacyLevelOptions ??
		creatorInfo?.privacyLevelOptions ??
		creatorInfo?.privacy_level_options ??
		creatorInfo?.privacy_levels ??
		root?.privacy_level_options;

	const parsedLevels: Array<{ value: string; label: string }> = [];
	if (Array.isArray(rawLevels)) {
		for (const entry of rawLevels) {
			if (typeof entry === "string" && entry.trim()) {
				const value = entry.trim();
				parsedLevels.push({
					value,
					label: TIKTOK_PRIVACY_LABELS[value] ?? value,
				});
			} else {
				const obj = asRecord(entry);
				if (obj && typeof obj.value === "string" && obj.value.trim()) {
					const value = obj.value.trim();
					const rawLabel =
						typeof obj.label === "string" && obj.label.trim()
							? obj.label.trim()
							: value;
					parsedLevels.push({
						value,
						label:
							rawLabel === value
								? (TIKTOK_PRIVACY_LABELS[value] ?? rawLabel)
								: rawLabel,
					});
				}
			}
		}
	}

	const privacyLevels =
		parsedLevels.length > 0 ? parsedLevels : DEFAULT_TIKTOK_PRIVACY_OPTIONS;

	const interactionObj =
		asRecord(root?.interactionSettings) ??
		asRecord(creatorInfo?.interactionSettings);

	const commentAllowed =
		interactionObj && typeof interactionObj.comment === "boolean"
			? interactionObj.comment
			: !Boolean(
					root?.commentDisabled ??
						creatorInfo?.commentDisabled ??
						creatorInfo?.comment_disabled,
				);
	const duetAllowed =
		interactionObj && typeof interactionObj.duet === "boolean"
			? interactionObj.duet
			: !Boolean(
					root?.duetDisabled ??
						creatorInfo?.duetDisabled ??
						creatorInfo?.duet_disabled,
				);
	const stitchAllowed =
		interactionObj && typeof interactionObj.stitch === "boolean"
			? interactionObj.stitch
			: !Boolean(
					root?.stitchDisabled ??
						creatorInfo?.stitchDisabled ??
						creatorInfo?.stitch_disabled,
				);

	const rawMaxDur =
		root?.maxVideoDurationSec ??
		creatorInfo?.maxVideoDurationSec ??
		creatorInfo?.max_video_post_duration_sec ??
		creatorInfo?.max_video_duration_sec;
	const maxVideoDurationSec =
		typeof rawMaxDur === "number" && Number.isFinite(rawMaxDur) && rawMaxDur > 0
			? rawMaxDur
			: null;

	const canPostMore =
		root?.canPostMore !== false &&
		creatorInfo?.canPostMore !== false &&
		creatorInfo?.can_post_more !== false &&
		creatorInfo?.can_post !== false;

	return {
		privacyLevels,
		privacyOptions: privacyLevels,
		interactionSettings: {
			comment: commentAllowed,
			duet: duetAllowed,
			stitch: stitchAllowed,
		},
		commentDisabled: !commentAllowed,
		duetDisabled: !duetAllowed,
		stitchDisabled: !stitchAllowed,
		maxVideoDurationSec,
		canPostMore,
	};
}

/* ─── Contratos do Compositor Universal Multi-Redes ────────────────────────── */

export interface WhatsappConversationDestination {
	id: string;
	title: string;
	phone: string;
	status?: string;
	updatedAt?: string;
}

export interface UniversalPublishTargetPayload {
	platform: string;
	accountId: string;
	provider?: string;
	username?: string;
	instagram?: {
		contentType?: "reel" | "feed" | "story";
	};
	tiktok?: {
		privacyLevel?: string;
		allowComment?: boolean;
		allowDuet?: boolean;
		allowStitch?: boolean;
		videoMadeWithAi?: boolean;
	};
	youtube?: {
		title: string;
		privacyStatus: "public" | "unlisted" | "private";
		madeForKids?: boolean;
	};
	telegram?: {
		chatId: string;
	};
	chatId?: string;
}

interface AiGeneratedSocialCopy {
	source?: string;
	baseCaption?: string;
	youtubeTitle?: string;
	byPlatform?: Record<
		string,
		{
			caption?: string;
			title?: string;
			hashtags?: string[];
		}
	>;
}

function mergeCaptionAndHashtags(caption?: string, hashtags?: string[]): string {
	const cleanCaption = (caption ?? "").trim();
	if (!Array.isArray(hashtags) || hashtags.length === 0) return cleanCaption;
	const missingTags = hashtags
		.map((tag) => {
			const trimmed = String(tag || "").trim();
			if (!trimmed) return "";
			return trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
		})
		.filter(
			(tag) =>
				Boolean(tag) &&
				!cleanCaption.toLowerCase().includes(tag.toLowerCase()),
		);
	if (missingTags.length === 0) return cleanCaption;
	return cleanCaption
		? `${cleanCaption}\n\n${missingTags.join(" ")}`
		: missingTags.join(" ");
}

function trimToPlatformLimit(text: string, limit: number): string {
	if (text.length <= limit) return text;
	if (limit <= 3) return text.slice(0, limit);
	const slice = text.slice(0, limit - 1);
	const lastBreak = Math.max(slice.lastIndexOf(" "), slice.lastIndexOf("\n"));
	if (lastBreak > Math.floor(limit * 0.72)) {
		return `${slice.slice(0, lastBreak).trimEnd()}…`;
	}
	return `${slice.trimEnd()}…`;
}

export interface SocialPublishComposerProps {
	lockedAsset?: ContentAsset | null;
	initialAssetId?: string;
	initialTitle?: string;
	externalScheduleRequest?: {
		when: string;
		nonce: number;
	} | null;
	compact?: boolean;
	onCancel?: () => void;
	onPublished?: (publication: PicsartSocialPublishRecord) => void;
}

export function SocialPublishComposer({
	lockedAsset = null,
	initialAssetId = "",
	initialTitle = "",
	externalScheduleRequest = null,
	compact = false,
	onCancel,
	onPublished,
}: SocialPublishComposerProps) {
	const { data, refresh } = useWorkspace();
	const [localSocialSnap, setLocalSocialSnap] =
		useState<UniversalSocialSnapshot | null>(null);

	const {
		isWatching,
		watchingPlatform,
		syncing: oauthSyncing,
		latestSnapshot,
		startWatching,
		triggerSyncNow,
	} = useSocialOAuthWatcher({
		onSynced: (snap) => setLocalSocialSnap(snap),
	});

	const socialSnapshot = useMemo(
		() =>
			readWorkspaceSocialSnapshot(
				data,
				localSocialSnap ?? latestSnapshot ?? undefined,
			),
		[data, localSocialSnap, latestSnapshot],
	);

	const orgTimeZone = resolveSafeTimeZone(data?.settings.timeZone);
	const postingSlots = data?.settings.postingSlots ?? [];

	// Acervo completo: exportações prontas, vídeos originais e imagens (.png/.jpg/.jpeg/.webp)
	const { exportAssets, sourceVideoAssets, imageAssets, publishableAssets } =
		useMemo(() => {
			const all = data?.assets ?? [];
			const exportsList = all.filter(
				(a) => a.kind === "export" && !isImageAsset(a),
			);
			const sourceVideos = all.filter(
				(a) => a.kind === "source" && isVideoAsset(a),
			);
			const images = all.filter((a) => isImageAsset(a));
			return {
				exportAssets: exportsList,
				sourceVideoAssets: sourceVideos,
				imageAssets: images,
				publishableAssets: [...exportsList, ...sourceVideos, ...images],
			};
		}, [data?.assets]);

	const [selectedAssetId, setSelectedAssetId] = useState(
		lockedAsset?.id || initialAssetId,
	);
	const [measuredDuration, setMeasuredDuration] = useState<number | null>(null);
	const [uploadingFile, setUploadingFile] = useState(false);

	useEffect(() => {
		if (lockedAsset?.id) {
			setSelectedAssetId(lockedAsset.id);
			return;
		}
		if (initialAssetId) {
			setSelectedAssetId(initialAssetId);
		}
	}, [lockedAsset?.id, initialAssetId]);

	useEffect(() => {
		if (!lockedAsset && !selectedAssetId && publishableAssets[0]?.id) {
			setSelectedAssetId(publishableAssets[0].id);
		}
	}, [lockedAsset, selectedAssetId, publishableAssets]);

	const selectedAsset = useMemo(() => {
		if (lockedAsset) return lockedAsset;
		return (
			publishableAssets.find((a) => a.id === selectedAssetId) ??
			(data?.assets ?? []).find((a) => a.id === selectedAssetId) ??
			null
		);
	}, [lockedAsset, publishableAssets, data?.assets, selectedAssetId]);

	useEffect(() => {
		setMeasuredDuration(null);
	}, [selectedAsset?.id]);

	const effectiveDurationSec = useMemo(
		() => measuredDuration ?? readAssetDurationSec(selectedAsset),
		[measuredDuration, selectedAsset],
	);
	const selectedIsImage = isImageAsset(selectedAsset);

	// Contas conectadas + seleção
	const accounts = socialSnapshot.accounts;
	const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
	const initializedAccountsRef = useRef(false);

	useEffect(() => {
		if (accounts.length === 0) return;
		if (!initializedAccountsRef.current) {
			const postable = accounts
				.filter((acc) => acc.canPost)
				.map((acc) => acc.accountId);
			setSelectedAccountIds(postable);
			initializedAccountsRef.current = true;
			return;
		}
		setSelectedAccountIds((prev) =>
			prev.filter((id) =>
				accounts.some((acc) => acc.accountId === id && acc.canPost),
			),
		);
	}, [accounts]);

	const selectedAccounts = useMemo(
		() =>
			accounts.filter(
				(acc) => acc.canPost && selectedAccountIds.includes(acc.accountId),
			),
		[accounts, selectedAccountIds],
	);

	// Destino WhatsApp integrado (Conversas do CRM)
	const [whatsappEnabled, setWhatsappEnabled] = useState(false);
	const [waQuery, setWaQuery] = useState("");
	const [waLoading, setWaLoading] = useState(false);
	const [waResults, setWaResults] = useState<WhatsappConversationDestination[]>(
		[],
	);
	const [selectedWaConversations, setSelectedWaConversations] = useState<
		WhatsappConversationDestination[]
	>([]);

	useEffect(() => {
		if (!whatsappEnabled) return;
		let cancelled = false;
		const timer = window.setTimeout(
			() => {
				setWaLoading(true);
				void workspaceRequest<{
					ok?: boolean;
					conversations?: WhatsappConversationDestination[];
				}>({
					action: "whatsapp_destinations",
					query: waQuery.trim(),
				})
					.then((res) => {
						if (cancelled) return;
						setWaResults(
							Array.isArray(res?.conversations) ? res.conversations : [],
						);
					})
					.catch(() => {
						if (!cancelled) setWaResults([]);
					})
					.finally(() => {
						if (!cancelled) setWaLoading(false);
					});
			},
			waQuery.trim() ? 220 : 0,
		);
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
		};
	}, [whatsappEnabled, waQuery]);

	function toggleWaConversation(conv: WhatsappConversationDestination) {
		setSelectedWaConversations((prev) =>
			prev.some((item) => item.id === conv.id)
				? prev.filter((item) => item.id !== conv.id)
				: [...prev, conv],
		);
	}

	// Plataformas ativas marcadas no momento
	const activePlatforms = useMemo(() => {
		const list: UniversalSocialPlatform[] = [];
		for (const acc of selectedAccounts) {
			if (!list.includes(acc.platform)) {
				list.push(acc.platform);
			}
		}
		if (whatsappEnabled && !list.includes("whatsapp")) {
			list.push("whatsapp");
		}
		return list;
	}, [selectedAccounts, whatsappEnabled]);

	// Legendas + IA de Copy + Abas por rede
	const [copyBrief, setCopyBrief] = useState("");
	const [generatingCopy, setGeneratingCopy] = useState(false);
	const [copyMode, setCopyMode] = useState<"single" | "per_platform">("single");
	const [autoSplitNotice, setAutoSplitNotice] = useState("");
	const [baseCaption, setBaseCaption] = useState("");
	const [captionsByPlatform, setCaptionsByPlatform] = useState<
		Record<string, string>
	>({});
	const [activeCopyTab, setActiveCopyTab] = useState<string>("instagram");

	useEffect(() => {
		if (
			activePlatforms.length > 0 &&
			!activePlatforms.includes(activeCopyTab)
		) {
			setActiveCopyTab(activePlatforms[0] || "instagram");
		}
	}, [activePlatforms, activeCopyTab]);

	// Se a legenda única ultrapassar o limite de alguma rede curta selecionada (X 280, Bluesky 300, Threads 500...), abre abas por rede automaticamente
	useEffect(() => {
		if (copyMode !== "single" || !baseCaption) return;
		const exceededPlatform = activePlatforms.find(
			(plat) => baseCaption.length > getUniversalPlatformMeta(plat).charLimit,
		);
		if (!exceededPlatform) return;

		const meta = getUniversalPlatformMeta(exceededPlatform);
		setCaptionsByPlatform((prev) => {
			const next = { ...prev };
			for (const plat of activePlatforms) {
				if (!next[plat]) {
					next[plat] = baseCaption;
				}
			}
			return next;
		});
		setCopyMode("per_platform");
		setActiveCopyTab(exceededPlatform);
		setAutoSplitNotice(
			`Sua legenda passou de ${meta.charLimit} caracteres no ${meta.label}. Ativamos a personalização por rede para adaptar sem cortar as outras plataformas.`,
		);
	}, [baseCaption, copyMode, activePlatforms]);

	function getEffectiveCaptionForPlatform(platform: string): string {
		if (copyMode === "per_platform") {
			return captionsByPlatform[platform] ?? baseCaption;
		}
		return baseCaption;
	}

	function setPlatformCaptionValue(platform: string, value: string) {
		setCaptionsByPlatform((prev) => ({
			...prev,
			[platform]: value,
		}));
	}

	async function handleGenerateAiCopy() {
		setGeneratingCopy(true);
		setError("");
		setAutoSplitNotice("");
		try {
			const targetPlatforms =
				activePlatforms.length > 0
					? activePlatforms
					: ["instagram", "tiktok", "youtube"];
			const title =
				initialTitle.trim() || cleanMediaTitle(selectedAsset?.name);

			const res = await crmAiPost<AiGeneratedSocialCopy>({
				action: "generate_social_copy",
				title,
				brief: copyBrief.trim() || title,
				platforms: targetPlatforms,
				...(effectiveDurationSec ? { durationSec: effectiveDurationSec } : {}),
			});

			const nextBase = (res.baseCaption ?? "").trim();
			if (nextBase) {
				setBaseCaption(nextBase);
			}

			const suggestedYtTitle = (
				res.youtubeTitle ??
				res.byPlatform?.youtube?.title ??
				""
			).trim();
			if (suggestedYtTitle) {
				youtubeTitleEditedRef.current = true;
				setYoutubeTitle(suggestedYtTitle.slice(0, 100));
			}

			const byPlat = res.byPlatform ?? {};
			const entries = Object.entries(byPlat);
			if (entries.length > 0) {
				const mapped: Record<string, string> = {};
				for (const [plat, item] of entries) {
					const normPlat = getUniversalPlatformMeta(plat).platform;
					const text = mergeCaptionAndHashtags(item?.caption, item?.hashtags);
					if (text) {
						mapped[normPlat] = text;
					}
				}
				if (Object.keys(mapped).length > 0) {
					setCaptionsByPlatform((prev) => ({
						...prev,
						...mapped,
					}));
					setCopyMode("per_platform");
					setActiveCopyTab(
						targetPlatforms[0] || Object.keys(mapped)[0] || "instagram",
					);
				}
			}
		} catch (err) {
			setError(
				err instanceof Error
					? err.message
					: "Não foi possível gerar as legendas com IA agora.",
			);
		} finally {
			setGeneratingCopy(false);
		}
	}

	// Opções específicas por plataforma: Instagram, TikTok, YouTube e Telegram
	const [igContentType, setIgContentType] = useState<"reel" | "story">("reel");

	const [tiktokPrivacy, setTiktokPrivacy] = useState("PUBLIC_TO_EVERYONE");
	const [tiktokAllowComment, setTiktokAllowComment] = useState(true);
	const [tiktokAllowDuet, setTiktokAllowDuet] = useState(true);
	const [tiktokAllowStitch, setTiktokAllowStitch] = useState(true);
	const [tiktokMadeWithAi, setTiktokMadeWithAi] = useState(false);
	const [tiktokRawOptions, setTiktokRawOptions] = useState<
		Record<string, unknown> | null
	>(null);
	const [tiktokLoading, setTiktokLoading] = useState(false);
	const fetchedTikTokKeyRef = useRef("");

	const [youtubeTitle, setYoutubeTitle] = useState(() =>
		cleanMediaTitle(initialTitle || lockedAsset?.name),
	);
	const youtubeTitleEditedRef = useRef(false);
	const [youtubePrivacy, setYoutubePrivacy] = useState<
		"public" | "unlisted" | "private"
	>("public");
	const [youtubeMadeForKids, setYoutubeMadeForKids] = useState(false);

	const [telegramChatId, setTelegramChatId] = useState("");

	useEffect(() => {
		if (!selectedAsset) return;
		if (!youtubeTitleEditedRef.current || !youtubeTitle.trim()) {
			setYoutubeTitle(cleanMediaTitle(initialTitle || selectedAsset.name));
		}
	}, [selectedAsset, initialTitle, youtubeTitle]);

	const hasInstagram = selectedAccounts.some(
		(acc) => acc.platform === "instagram",
	);
	const selectedTikTok = selectedAccounts.find(
		(acc) => acc.platform === "tiktok",
	);
	const hasYoutube = selectedAccounts.some((acc) => acc.platform === "youtube");
	const hasTelegram = selectedAccounts.some(
		(acc) => acc.platform === "telegram",
	);

	useEffect(() => {
		const targetAccountId = selectedTikTok?.accountId || "";
		const mediaType = selectedIsImage ? "photo" : "video";
		const cacheKey = targetAccountId ? `${targetAccountId}:${mediaType}` : "";
		if (!cacheKey || fetchedTikTokKeyRef.current === cacheKey) return;

		fetchedTikTokKeyRef.current = cacheKey;
		let cancelled = false;
		setTiktokLoading(true);
		void workspaceRequest<{
			ok?: boolean;
			options?: Record<string, unknown>;
		}>({
			action: "social_tiktok_options",
			accountId: targetAccountId,
			mediaType,
		})
			.then((res) => {
				if (cancelled) return;
				if (res?.options) {
					setTiktokRawOptions(res.options);
				}
			})
			.catch(() => {
				// Mantém opções seguras caso a consulta ao vivo oscile
			})
			.finally(() => {
				if (!cancelled) setTiktokLoading(false);
			});

		return () => {
			cancelled = true;
		};
	}, [selectedTikTok?.accountId, selectedIsImage]);

	const tiktokRules = useMemo(
		() => extractTikTokCreatorRules(tiktokRawOptions),
		[tiktokRawOptions],
	);

	// Atualiza imediatamente o privacyLevel se o valor atual não estiver na lista real retornada pela conta TikTok
	useEffect(() => {
		if (tiktokRules.privacyLevels.length === 0) return;
		if (!tiktokRules.privacyLevels.some((opt) => opt.value === tiktokPrivacy)) {
			const firstAllowed = tiktokRules.privacyLevels[0]?.value;
			if (firstAllowed) {
				setTiktokPrivacy(firstAllowed);
			}
		}
	}, [tiktokRules.privacyLevels, tiktokPrivacy]);

	const tiktokDurationExceeded = Boolean(
		selectedTikTok &&
			!selectedIsImage &&
			tiktokRules.maxVideoDurationSec !== null &&
			effectiveDurationSec !== null &&
			effectiveDurationSec > tiktokRules.maxVideoDurationSec,
	);
	const tiktokBlockedByQuota = Boolean(
		selectedTikTok && tiktokRules.canPostMore === false,
	);

	// Agendamento no fuso da empresa
	const [publishMode, setPublishMode] = useState<"now" | "schedule">("now");
	const [scheduleWhen, setScheduleWhen] = useState(() =>
		defaultScheduleInTimeZone(orgTimeZone),
	);
	const [calendarPickedBanner, setCalendarPickedBanner] = useState("");

	useEffect(() => {
		if (!externalScheduleRequest?.when) return;
		setPublishMode("schedule");
		setScheduleWhen(externalScheduleRequest.when);
		setCalendarPickedBanner(
			`Horário preenchido pelo calendário (${orgTimeZone}).`,
		);
	}, [externalScheduleRequest, orgTimeZone]);

	// Estados de conexão rápida e envio
	const [connectingKey, setConnectingKey] = useState<string | null>(null);
	const [connectMessage, setConnectMessage] = useState("");
	const [showQuickConnect, setShowQuickConnect] = useState(false);
	const [busy, setBusy] = useState(false);
	const enviando = useRef(false);
	const [conferencia, setConferencia] = useState<string | null>(null);
	const [error, setError] = useState("");
	const [publishedResult, setPublishedResult] =
		useState<PicsartSocialPublishRecord | null>(null);

	const shortestSelectedLimit = useMemo(() => {
		if (activePlatforms.length === 0) return 2200;
		let min = 5000;
		for (const plat of activePlatforms) {
			const lim = getUniversalPlatformMeta(plat).charLimit;
			if (lim < min) min = lim;
		}
		return min;
	}, [activePlatforms]);

	const overLimitPlatforms = useMemo(() => {
		return activePlatforms.filter((plat) => {
			const text = getEffectiveCaptionForPlatform(plat);
			return text.length > getUniversalPlatformMeta(plat).charLimit;
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [activePlatforms, copyMode, baseCaption, captionsByPlatform]);

	const totalSelectedTargetsCount =
		selectedAccounts.length +
		(whatsappEnabled ? selectedWaConversations.length : 0);
	const destinosMarketing = selectedAccounts.filter(
		(acc) => (acc.provider || getUniversalPlatformMeta(acc.platform).defaultProvider) === "crm_social",
	);
	const haMarketing = destinosMarketing.length > 0;
	const misturaDestinos = haMarketing && destinosMarketing.length !== totalSelectedTargetsCount;

	function toggleAccount(accountId: string) {
		setPublishedResult(null);
		setSelectedAccountIds((prev) =>
			prev.includes(accountId)
				? prev.filter((id) => id !== accountId)
				: [...prev, accountId],
		);
	}

	async function handleConnectQuick(meta: UniversalSocialPlatformMeta) {
		const key = `${meta.defaultProvider}:${meta.platform}`;
		setConnectingKey(key);
		setError("");
		setConnectMessage("");
		try {
			const res = await workspaceRequest<{
				ok?: boolean;
				authUrl?: string | null;
				alreadyConnected?: boolean;
				message?: string;
			}>({
				action: "social_connect_link",
				platform: meta.platform,
				provider: meta.defaultProvider,
			});
			if (res.alreadyConnected) {
				await triggerSyncNow(true);
				setConnectMessage(
					res.message || `${meta.label} já está conectada e pronta!`,
				);
				return;
			}
			if (res.authUrl && typeof window !== "undefined") {
				window.open(res.authUrl, "_blank", "noopener,noreferrer");
				startWatching(meta.platform);
				setConnectMessage(
					`Conclua a autorização de ${meta.label} na nova guia — ela aparecerá conectada aqui automaticamente assim que você voltar!`,
				);
				return;
			}
			if (res.message) {
				setConnectMessage(res.message);
			}
		} catch (err) {
			setError(
				err instanceof Error
					? err.message
					: `Não foi possível iniciar a conexão com ${meta.label}.`,
			);
		} finally {
			setConnectingKey(null);
		}
	}

	async function handleUploadDirect(file: File) {
		setUploadingFile(true);
		setError("");
		try {
			const uploaded = await uploadAsset({ file, kind: "export" });
			setSelectedAssetId(uploaded.id);
			setPublishedResult(null);
		} catch (err) {
			setError(
				err instanceof Error
					? err.message
					: "Não foi possível enviar o arquivo para o acervo.",
			);
		} finally {
			setUploadingFile(false);
		}
	}

	async function handleSubmit() {
		if (enviando.current || conferencia) return;
		setError("");
		setPublishedResult(null);

		if (!selectedAsset) {
			setError("Selecione um vídeo ou imagem do acervo para publicar.");
			return;
		}
		if (misturaDestinos) {
			setError("Solicite a revisão do Marketing separadamente dos envios diretos.");
			return;
		}
		if (whatsappEnabled && selectedWaConversations.length === 0 && selectedAccounts.length === 0) {
			setError(
				"Marque pelo menos uma conversa do WhatsApp na lista ou selecione outra rede social.",
			);
			return;
		}
		if (totalSelectedTargetsCount === 0) {
			setError("Selecione ao menos uma rede social ou conversa do WhatsApp.");
			return;
		}
		if (selectedTikTok && tiktokLoading) {
			setError("Aguarde a leitura das regras da conta do TikTok terminar.");
			return;
		}
		if (tiktokBlockedByQuota) {
			setError(
				"A conta do TikTok selecionada atingiu o limite temporário de publicações da plataforma.",
			);
			return;
		}
		if (tiktokDurationExceeded && tiktokRules.maxVideoDurationSec) {
			setError(
				`Este vídeo tem ${Math.round(effectiveDurationSec || 0)}s, acima do máximo de ${tiktokRules.maxVideoDurationSec}s permitido para esta conta do TikTok.`,
			);
			return;
		}
		if (hasYoutube && !youtubeTitle.trim()) {
			setError("Informe o título obrigatório do Short / Vídeo para o YouTube.");
			return;
		}
		if (hasTelegram && !telegramChatId.trim()) {
			setError(
				"Informe o Chat ID ou @canal do Telegram para enviar nesta rede.",
			);
			return;
		}
		if (overLimitPlatforms.length > 0) {
			const labels = overLimitPlatforms
				.map((p) => getUniversalPlatformMeta(p).label)
				.join(", ");
			setError(
				`A legenda ultrapassa o limite máximo de caracteres em: ${labels}. Use o botão "Cortar no limite" antes de enviar.`,
			);
			return;
		}

		let scheduledForIso: string | null = null;
		if (publishMode === "schedule") {
			if (!scheduleWhen) {
				setError("Informe a data e o horário do agendamento.");
				return;
			}
			const converted = zonedLocalToUtcIso(scheduleWhen, orgTimeZone);
			if (!converted) {
				setError("Data ou horário inválidos.");
				return;
			}
			if (new Date(converted).getTime() < Date.now() + 2 * 60_000) {
				setError(
					`Escolha um horário pelo menos 2 minutos no futuro no fuso ${orgTimeZone}.`,
				);
				return;
			}
			scheduledForIso = converted;
		}

		const resolvedCaptionsByPlatform: Record<string, string> = {};
		for (const plat of activePlatforms) {
			resolvedCaptionsByPlatform[plat] = getEffectiveCaptionForPlatform(plat);
		}
		const fallbackCaption =
			baseCaption.trim() ||
			(activePlatforms[0]
				? (resolvedCaptionsByPlatform[activePlatforms[0]] ?? "")
				: "");

		const targets: UniversalPublishTargetPayload[] = selectedAccounts.map(
			(acc) => {
				const item: UniversalPublishTargetPayload = {
					platform: acc.platform,
					accountId: acc.accountId,
					provider: acc.provider || getUniversalPlatformMeta(acc.platform).defaultProvider,
					username: acc.username || acc.displayName,
				};
				if (acc.platform === "instagram") {
					item.instagram = { contentType: igContentType };
				} else if (acc.platform === "tiktok") {
					const duetBlocked = tiktokRules.duetDisabled || selectedIsImage;
					const stitchBlocked = tiktokRules.stitchDisabled || selectedIsImage;
					item.tiktok = {
						privacyLevel: tiktokPrivacy,
						allowComment: tiktokRules.commentDisabled
							? false
							: tiktokAllowComment,
						allowDuet: duetBlocked ? false : tiktokAllowDuet,
						allowStitch: stitchBlocked ? false : tiktokAllowStitch,
						videoMadeWithAi: tiktokMadeWithAi,
					};
				} else if (acc.platform === "youtube") {
					item.youtube = {
						title: youtubeTitle.trim().slice(0, 100),
						privacyStatus: youtubePrivacy,
						madeForKids: youtubeMadeForKids,
					};
				} else if (acc.platform === "telegram") {
					item.telegram = { chatId: telegramChatId.trim() };
					item.chatId = telegramChatId.trim();
				}
				return item;
			},
		);

		if (whatsappEnabled) {
			for (const conv of selectedWaConversations) {
				targets.push({
					platform: "whatsapp",
					accountId: conv.id,
					provider: "whatsapp",
					username: conv.title || conv.phone,
				});
			}
		}

		const conversas = targets.filter(t => t.platform === "whatsapp").map(t => t.accountId);
		enviando.current = true;
		setBusy(true);
		try {
			const res = await workspaceRequest<{
				ok: boolean;
				publication: PicsartSocialPublishRecord;
			}>({
				action: "social_publish",
				assetId: selectedAsset.id,
				caption: fallbackCaption,
				captionsByPlatform: resolvedCaptionsByPlatform,
				targets,
				scheduledFor: scheduledForIso,
				timezone: orgTimeZone,
			});
			if (haMarketing) {
				const registro = res?.publication;
				const destinosCertos = registro?.assetId === selectedAsset.id &&
					Array.isArray(registro.targets) && registro.targets.length === targets.length &&
					targets.every((alvo) => registro.targets.some((t) =>
						t.accountId === alvo.accountId && t.platform === alvo.platform &&
						t.provider === "crm_social" && t.status === registro.status));
				if (destinosCertos && res?.ok === false && registro.status === "failed" && registro.error) {
					setError(registro.error);
					return;
				}
				const avisoMarketing = destinosCertos && res?.ok === true &&
					registro.status === "review" && registro.marketingPostId
					? "Revisão solicitada. A aprovação e o agendamento são feitos no Marketing."
					: destinosCertos && registro.status === "draft" && registro.marketingPostId
						? "Rascunho criado. Confira a solicitação de revisão no Marketing antes de repetir."
						: "Solicitação não confirmada. Confira as postagens no Marketing antes de repetir.";
				if (avisoMarketing) {
					setConferencia(avisoMarketing);
					await refresh();
					return;
				}
			}
			const aviso = avisoDeEnvioWhatsapp(res.ok ? res.publication : null, conversas, Boolean(scheduledForIso));
			if (aviso) {
				setConferencia(aviso);
				await refresh();
				return;
			}
			setPublishedResult(res.publication);
			await refresh();
			onPublished?.(res.publication);
		} catch (err) {
			if (haMarketing) {
				setConferencia(atual => atual ?? "Solicitação não confirmada. Confira as postagens no Marketing antes de repetir.");
			} else if (conversas.length) {
				setConferencia(atual => atual ?? avisoDeEnvioWhatsapp(null, conversas, Boolean(scheduledForIso)));
			}
			setError(
				err instanceof Error
					? err.message
					: "Não foi possível concluir a publicação nas redes selecionadas.",
			);
		} finally {
			enviando.current = false;
			setBusy(false);
		}
	}

	const matonDiagnosticHints = useMemo(() => {
		const notes: Array<{ key: string; label: string; text: string }> = [];
		for (const conn of socialSnapshot.matonConnections) {
			if (!conn.diagnostic) continue;
			const guessedPlat = conn.app.toLowerCase().includes("youtube")
				? "youtube"
				: conn.app.toLowerCase().includes("google")
					? "googlebusiness"
					: conn.app.toLowerCase().includes("facebook")
						? "facebook"
						: conn.app.toLowerCase().includes("linkedin")
							? "linkedin"
							: conn.app;
			const friendly = formatFriendlySocialDiagnostic(
				guessedPlat,
				conn.diagnostic,
				conn.status,
			);
			if (friendly) {
				notes.push({
					key: `${conn.app}-${conn.connectionId || notes.length}`,
					label: getUniversalPlatformMeta(guessedPlat).label,
					text: friendly,
				});
			}
		}
		return notes;
	}, [socialSnapshot.matonConnections]);

	if (conferencia) {
		return (
			<div className="ops-alert" role="alert">
				<p>{conferencia}</p>
				{error && <p>{error}</p>}
				<div className="ops-intake-actions">
					{haMarketing ? (
						socialSnapshot.canOpenMarketing ? (
							<a className="ops-button" href="/app/marketing/postagens" target="_top">
								Conferir no Marketing
							</a>
						) : (
							<span>Peça a um gestor que confira a postagem no Marketing antes de repetir.</span>
						)
					) : (
						<Link className="ops-button" href="/agenda" onClick={() => onCancel?.()}>
							Ver na Agenda
						</Link>
					)}
					<button type="button" className="ops-button" disabled={busy} onClick={() => {
						setError("");
						setConferencia(null);
					}}>
						{haMarketing ? "Conferi a postagem" : "Conferi os destinos"}
					</button>
				</div>
			</div>
		);
	}

	if (publishedResult && compact) {
		return (
			<div style={{ display: "grid", gap: 14 }}>
				<div className="ops-intake-started" style={{ margin: 0 }}>
					<CircleCheckBig size={20} />
					<div>
						<strong>
							{publishedResult.scheduledFor
								? "Agendamento confirmado!"
								: "Conteúdo enviado para publicação!"}
						</strong>
						<span>
							{publishedResult.targets.length}{" "}
							{publishedResult.targets.length === 1
								? "destino recebeu"
								: "destinos receberam"}{" "}
							o envio. Você pode acompanhar os links e status na Agenda.
						</span>
					</div>
				</div>

				<div className="ops-row wrap" style={{ gap: 8 }}>
					{publishedResult.targets
						.filter((t) => Boolean(t.permalink))
						.map((t) => {
							const meta = getUniversalPlatformMeta(t.platform);
							return (
								<a
									key={`${t.platform}-${t.accountId}`}
									className="ops-button small"
									href={t.permalink || "#"}
									target="_blank"
									rel="noreferrer"
								>
									<ExternalLink size={12} /> Abrir post ({meta.shortLabel}) ↗
								</a>
							);
						})}
				</div>

				<div className="ops-intake-actions">
					<Link
						className="ops-button"
						href="/agenda"
						onClick={() => onCancel?.()}
					>
						Ver na Agenda
					</Link>
					<button
						type="button"
						className="ops-button primary"
						onClick={() => onCancel?.()}
					>
						Concluir
					</button>
				</div>
			</div>
		);
	}

	return (
		<div className="ops-composer-root">
			{/* 1. Seleção de Mídia (Vídeo ou Imagem) */}
			{!lockedAsset ? (
				<div className="ops-composer-media-row">
					{selectedAsset && (
						<div className="ops-composer-preview-thumb">
							{selectedIsImage ? (
								<img
									src={assetUrl(selectedAsset.id)}
									alt={selectedAsset.name}
								/>
							) : (
								<TaskThumbnail
									assetId={selectedAsset.id}
									onDuration={(sec) => setMeasuredDuration(sec)}
								/>
							)}
						</div>
					)}
					<div style={{ display: "grid", gap: 8, minWidth: 0, flex: 1 }}>
						<label className="ops-field" style={{ marginBottom: 0 }}>
							<span className="ops-row between wrap" style={{ gap: 6 }}>
								<span>Vídeo ou imagem do acervo</span>
								{selectedAsset && (
									<small>
										{selectedIsImage ? "Imagem" : "Vídeo"}
										{effectiveDurationSec
											? ` · ${Math.round(effectiveDurationSec)}s`
											: ""}
									</small>
								)}
							</span>
							<select
								aria-label="Vídeo pronto para publicar"
								value={selectedAssetId}
								onChange={(e) => {
									youtubeTitleEditedRef.current = false;
									setPublishedResult(null);
									setSelectedAssetId(e.target.value);
								}}
							>
								<option value="">
									Escolha um vídeo ou imagem para publicar
								</option>
								{exportAssets.length > 0 && (
									<optgroup label="Vídeos editados / exportados">
										{exportAssets.map((a) => (
											<option key={a.id} value={a.id}>
												{a.name}
											</option>
										))}
									</optgroup>
								)}
								{sourceVideoAssets.length > 0 && (
									<optgroup label="Vídeos originais do acervo">
										{sourceVideoAssets.map((a) => (
											<option key={a.id} value={a.id}>
												{a.name}
											</option>
										))}
									</optgroup>
								)}
								{imageAssets.length > 0 && (
									<optgroup label="Imagens (.png, .jpg, .webp)">
										{imageAssets.map((a) => (
											<option key={a.id} value={a.id}>
												{a.name}
											</option>
										))}
									</optgroup>
								)}
							</select>
						</label>
						<div className="ops-row wrap" style={{ gap: 8 }}>
							<label className="ops-button small" style={{ cursor: "pointer" }}>
								{uploadingFile ? (
									<LoaderCircle size={13} className="animate-spin" />
								) : selectedIsImage ? (
									<ImageIcon size={13} />
								) : (
									<Upload size={13} />
								)}
								<span>
									{uploadingFile
										? "Enviando arquivo…"
										: "Enviar vídeo ou imagem (.mp4, .png, .jpg, .webp)"}
								</span>
								<input
									type="file"
									accept="video/mp4,video/quicktime,video/webm,image/png,image/jpeg,image/webp"
									disabled={uploadingFile || busy}
									style={{ display: "none" }}
									onChange={(e) => {
										const file = e.target.files?.[0];
										e.target.value = "";
										if (file) void handleUploadDirect(file);
									}}
								/>
							</label>
						</div>
					</div>
				</div>
			) : (
				!selectedIsImage && (
					<video
						src={assetUrl(lockedAsset.id)}
						preload="metadata"
						muted
						style={{ display: "none" }}
						onLoadedMetadata={({ currentTarget }) => {
							if (
								Number.isFinite(currentTarget.duration) &&
								currentTarget.duration > 0
							) {
								setMeasuredDuration(currentTarget.duration);
							}
						}}
					/>
				)
			)}

			{/* 2. Seleção Multi-Redes + WhatsApp Integrado + Conectar mais redes */}
			<div style={{ display: "grid", gap: 10 }}>
				<div className="ops-row between wrap" style={{ gap: 8 }}>
					<strong style={{ fontSize: 12.5 }}>
						Canais de destino ({totalSelectedTargetsCount}{" "}
						{totalSelectedTargetsCount === 1 ? "selecionado" : "selecionados"})
					</strong>
					<div className="ops-row wrap" style={{ gap: 6 }}>
						{accounts.some((a) => a.canPost) && (
							<button
								type="button"
								className="ops-button small"
								onClick={() =>
									setSelectedAccountIds(
										accounts
											.filter((a) => a.canPost)
											.map((a) => a.accountId),
									)
								}
							>
								Marcar todas
							</button>
						)}
						<button
							type="button"
							className="ops-button small"
							disabled={oauthSyncing}
							onClick={() => void triggerSyncNow(true)}
						>
							<RefreshCw
								size={12}
								className={oauthSyncing ? "animate-spin" : undefined}
							/>
							{oauthSyncing ? "Sincronizando…" : "Atualizar canais"}
						</button>
						<button
							type="button"
							className={
								"ops-button small" + (showQuickConnect ? " primary" : "")
							}
							onClick={() => setShowQuickConnect((prev) => !prev)}
						>
							<Plus size={12} /> Conectar mais redes
						</button>
					</div>
				</div>

				{isWatching && (
					<div className="ops-oauth-watch-banner" role="status">
						<LoaderCircle size={14} className="animate-spin" />
						<span>
							Aguardando conclusão do login
							{watchingPlatform
								? ` em ${getUniversalPlatformMeta(watchingPlatform).label}`
								: ""}{" "}
							— assim que autorizar na guia aberta, sua conta aparecerá aqui
							sozinha!
						</span>
					</div>
				)}

				{connectMessage && !isWatching && (
					<div className="ops-oauth-watch-banner">
						<Check size={14} />
						<span>{connectMessage}</span>
					</div>
				)}

				{matonDiagnosticHints.map((hint) => (
					<div key={hint.key} className="ops-diagnostic-note">
						<AlertTriangle size={14} />
						<span>
							<strong>{hint.label}:</strong> {hint.text}
						</span>
					</div>
				))}

				<div className="ops-multi-account-grid">
					{accounts.map((acc) => {
						const meta = getUniversalPlatformMeta(acc.platform);
						const isSelected =
							acc.canPost && selectedAccountIds.includes(acc.accountId);
						const handle =
							formatSocialHandleUniversal(acc.username, acc.displayName) ||
							meta.label;
						const originLabel = getProviderBadgeLabel(acc.provider);

						return (
							<button
								key={acc.accountId}
								type="button"
								disabled={!acc.canPost}
								className={
									"ops-multi-account-chip" + (isSelected ? " selected" : "")
								}
								onClick={() => toggleAccount(acc.accountId)}
							>
								<span
									className="ops-social-badge"
									data-platform={acc.platform}
								>
									{meta.shortLabel}
								</span>
								<span
									style={{
										minWidth: 0,
										flex: 1,
										display: "grid",
										gap: 2,
									}}
								>
									<span
										className="ops-row"
										style={{ gap: 6, justifyContent: "space-between" }}
									>
										<strong
											style={{
												fontSize: 12,
												overflow: "hidden",
												textOverflow: "ellipsis",
												whiteSpace: "nowrap",
											}}
										>
											{meta.label}
										</strong>
										<span className="ops-provider-tag">{originLabel}</span>
									</span>
									<small
										style={{
											fontSize: 11,
											color: "var(--ops-muted)",
											overflow: "hidden",
											textOverflow: "ellipsis",
											whiteSpace: "nowrap",
										}}
									>
										{handle}
										{!acc.canPost ? " · sem permissão de postagem" : ""}
									</small>
								</span>
								{isSelected && (
									<span className="ops-social-status-active">
										<Check size={11} />
									</span>
								)}
							</button>
						);
					})}

					{/* Cartão Fixo: WhatsApp (Conversas do CRM) */}
					<button
						type="button"
						className={
							"ops-multi-account-chip" + (whatsappEnabled ? " selected" : "")
						}
						onClick={() => setWhatsappEnabled((prev) => !prev)}
					>
						<span className="ops-social-badge" data-platform="whatsapp">
							WA
						</span>
						<span
							style={{
								minWidth: 0,
								flex: 1,
								display: "grid",
								gap: 2,
							}}
						>
							<span
								className="ops-row"
								style={{ gap: 6, justifyContent: "space-between" }}
							>
								<strong style={{ fontSize: 12 }}>
									WhatsApp (Conversas do CRM)
								</strong>
								<span className="ops-provider-tag">CRM</span>
							</span>
							<small
								style={{
									fontSize: 11,
									color: "var(--ops-muted)",
									overflow: "hidden",
									textOverflow: "ellipsis",
									whiteSpace: "nowrap",
								}}
							>
								{whatsappEnabled && selectedWaConversations.length > 0
									? `${selectedWaConversations.length} conversa(s) marcada(s)`
									: "Enviar ou agendar em conversas"}
							</small>
						</span>
						{whatsappEnabled && (
							<span className="ops-social-status-active">
								<Check size={11} />
							</span>
						)}
					</button>
				</div>

				{/* Buscador Rápido de Conversas WhatsApp */}
				{whatsappEnabled && (
					<div className="ops-wa-picker">
						<div className="ops-row between wrap" style={{ gap: 8 }}>
							<strong className="ops-row" style={{ fontSize: 12, gap: 6 }}>
								<MessageCircle size={14} /> Escolha as conversas do WhatsApp (
								{selectedWaConversations.length} marcada
								{selectedWaConversations.length === 1 ? "" : "s"})
							</strong>
							<div className="ops-row wrap" style={{ gap: 6 }}>
								{selectedWaConversations.length > 0 && (
									<button
										type="button"
										className="ops-button small"
										onClick={() => setSelectedWaConversations([])}
									>
										Limpar seleção
									</button>
								)}
								{selectedAsset && canSendToWhatsapp() && (
									<button
										type="button"
										className="ops-button small"
										onClick={() =>
											requestWhatsappSend({
												assetId: selectedAsset.id,
												assetName: selectedAsset.name,
											})
										}
									>
										<ExternalLink size={12} /> Abrir modal completo do CRM
									</button>
								)}
							</div>
						</div>

						<div style={{ position: "relative" }}>
							<Search
								size={14}
								style={{
									position: "absolute",
									left: 11,
									top: "50%",
									transform: "translateY(-50%)",
									opacity: 0.65,
									pointerEvents: "none",
								}}
							/>
							<input
								type="search"
								value={waQuery}
								onChange={(e) => setWaQuery(e.target.value)}
								placeholder="Buscar contato, grupo ou telefone..."
								aria-label="Buscar conversas do WhatsApp"
								style={{ paddingLeft: 32, paddingTop: 8, paddingBottom: 8 }}
							/>
						</div>

						{selectedWaConversations.length > 0 && (
							<div className="ops-row wrap" style={{ gap: 6 }}>
								{selectedWaConversations.map((conv) => (
									<button
										key={conv.id}
										type="button"
										className="ops-badge connected"
										onClick={() => toggleWaConversation(conv)}
										title="Clique para desmarcar"
									>
										<span>{conv.title || conv.phone}</span>
										<span>×</span>
									</button>
								))}
							</div>
						)}

						<div className="ops-wa-results">
							{waLoading ? (
								<div className="ops-muted" style={{ padding: "8px 4px" }}>
									Consultando conversas abertas do CRM…
								</div>
							) : waResults.length === 0 ? (
								<div className="ops-muted" style={{ padding: "8px 4px" }}>
									Nenhuma conversa encontrada para este filtro.
								</div>
							) : (
								waResults.map((conv) => {
									const checked = selectedWaConversations.some(
										(c) => c.id === conv.id,
									);
									return (
										<label key={conv.id} className="ops-wa-row">
											<input
												type="checkbox"
												checked={checked}
												onChange={() => toggleWaConversation(conv)}
											/>
											<span style={{ minWidth: 0, flex: 1 }}>
												<strong>{conv.title || conv.phone}</strong>
												{conv.phone && conv.title !== conv.phone && (
													<small> · {conv.phone}</small>
												)}
											</span>
										</label>
									);
								})
							)}
						</div>
					</div>
				)}

				{/* Barra compacta "+ Conectar mais redes" (Picsart + Maton) */}
				{(showQuickConnect || accounts.length === 0) && (
					<div className="ops-quick-connect-bar">
						<div className="ops-row between wrap" style={{ gap: 8 }}>
							<small style={{ fontWeight: 600, color: "var(--ops-soft-text)" }}>
								+ Conectar mais redes em 1 clique (OAuth oficial):
							</small>
							<button
								type="button"
								className="ops-badge"
								onClick={openCrmSocialConnections}
							>
								Conexões → Redes Sociais do CRM <ExternalLink size={11} />
							</button>
						</div>
						<div className="ops-quick-connect-chips">
							{QUICK_CONNECT_PLATFORMS.map((meta) => {
								const key = `${meta.defaultProvider}:${meta.platform}`;
								const isBusy = connectingKey === key;
								const alreadyHas = accounts.some(
									(a) => a.platform === meta.platform && a.canPost,
								);
								return (
									<button
										key={key}
										type="button"
										className="ops-quick-connect-btn"
										disabled={Boolean(connectingKey)}
										onClick={() => void handleConnectQuick(meta)}
									>
										<span
											className="ops-social-badge"
											data-platform={meta.platform}
										>
											{meta.shortLabel}
										</span>
										<span>
											{isBusy
												? "Abrindo…"
												: alreadyHas
													? `${meta.label} (+ conta)`
													: meta.label}
										</span>
										<small className="ops-provider-tag">
											{getProviderBadgeLabel(meta.defaultProvider)}
										</small>
									</button>
								);
							})}
						</div>
					</div>
				)}
			</div>

			{/* 3. IA Geradora de Legendas e Títulos por Rede + Limite de Caracteres */}
			<div className="ops-ai-copy-box">
				<div className="ops-row between wrap" style={{ gap: 8 }}>
					<span className="ops-row" style={{ gap: 6, fontSize: 12.5 }}>
						<Sparkles size={15} style={{ color: "var(--ops-lime)" }} />
						<strong>Assistente de Copy Multi-Redes</strong>
					</span>
					<div className="ops-copy-mode-switch" role="tablist">
						<button
							type="button"
							role="tab"
							aria-selected={copyMode === "single"}
							className={copyMode === "single" ? "active" : ""}
							onClick={() => {
								setAutoSplitNotice("");
								setCopyMode("single");
							}}
						>
							Legenda única
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={copyMode === "per_platform"}
							className={copyMode === "per_platform" ? "active" : ""}
							onClick={() => {
								setCaptionsByPlatform((prev) => {
									const next = { ...prev };
									for (const plat of activePlatforms) {
										if (next[plat] === undefined) next[plat] = baseCaption;
									}
									return next;
								});
								setCopyMode("per_platform");
							}}
						>
							Personalizar por rede
						</button>
					</div>
				</div>

				<div className="ops-ai-brief-row">
					<input
						type="text"
						value={copyBrief}
						onChange={(e) => setCopyBrief(e.target.value)}
						placeholder="Tema, oferta ou chamada do post (opcional — a IA adapta tom, tamanho e hashtags de cada rede)..."
						aria-label="Briefing rápido para gerar legendas por IA"
					/>
					<button
						type="button"
						className="ops-button primary small ops-ai-generate-btn"
						disabled={generatingCopy || busy}
						onClick={() => void handleGenerateAiCopy()}
					>
						{generatingCopy ? (
							<LoaderCircle size={14} className="animate-spin" />
						) : (
							<Sparkles size={14} />
						)}
						<span>
							{generatingCopy
								? "Adaptando por IA…"
								: "✨ Adaptar legendas e títulos por IA"}
						</span>
					</button>
				</div>

				{autoSplitNotice && (
					<div className="ops-diagnostic-note">
						<Sparkles size={13} />
						<span>{autoSplitNotice}</span>
					</div>
				)}

				{copyMode === "single" ? (
					<div style={{ display: "grid", gap: 6 }}>
						<div className="ops-row between wrap" style={{ gap: 8 }}>
							<span style={{ fontSize: 12, color: "var(--ops-soft-text)" }}>
								Legenda para todas as redes marcadas
							</span>
							<div className="ops-row" style={{ gap: 8 }}>
								<small
									className={
										baseCaption.length > shortestSelectedLimit
											? "ops-char-counter over"
											: "ops-char-counter"
									}
								>
									{baseCaption.length} / {shortestSelectedLimit}
								</small>
								{baseCaption.length > shortestSelectedLimit && (
									<button
										type="button"
										className="ops-button small danger"
										onClick={() =>
											setBaseCaption((curr) =>
												trimToPlatformLimit(curr, shortestSelectedLimit),
											)
										}
									>
										<Scissors size={12} /> Cortar no limite
									</button>
								)}
							</div>
						</div>
						<textarea
							placeholder="Escreva a legenda, chamada para ação e hashtags…"
							value={baseCaption}
							onChange={(e) => setBaseCaption(e.target.value)}
							style={{ minHeight: compact ? 84 : 98 }}
						/>
					</div>
				) : (
					<div style={{ display: "grid", gap: 8 }}>
						{activePlatforms.length > 0 ? (
							<>
								<div className="ops-copy-tabs" role="tablist">
									{activePlatforms.map((plat) => {
										const meta = getUniversalPlatformMeta(plat);
										const text = getEffectiveCaptionForPlatform(plat);
										const over = text.length > meta.charLimit;
										const isActive = activeCopyTab === plat;
										return (
											<button
												key={plat}
												type="button"
												role="tab"
												aria-selected={isActive}
												className={
													"ops-copy-tab" +
													(isActive ? " active" : "") +
													(over ? " over-limit" : "")
												}
												onClick={() => setActiveCopyTab(plat)}
											>
												<span
													className="ops-social-badge"
													data-platform={plat}
												>
													{meta.shortLabel}
												</span>
												<span>{meta.label}</span>
												<small>
													{text.length}/{meta.charLimit}
												</small>
											</button>
										);
									})}
								</div>

								{(() => {
									const currentPlat = activePlatforms.includes(activeCopyTab)
										? activeCopyTab
										: (activePlatforms[0] ?? "instagram");
									const meta = getUniversalPlatformMeta(currentPlat);
									const currentVal =
										getEffectiveCaptionForPlatform(currentPlat);
									const isOver = currentVal.length > meta.charLimit;
									return (
										<div style={{ display: "grid", gap: 6 }}>
											<div className="ops-row between wrap" style={{ gap: 8 }}>
												<span
													style={{
														fontSize: 12,
														fontWeight: 600,
														color: "var(--ops-soft-text)",
													}}
												>
													Texto exclusivo para {meta.label}
												</span>
												<div className="ops-row" style={{ gap: 8 }}>
													<small
														className={
															isOver
																? "ops-char-counter over"
																: "ops-char-counter"
														}
													>
														{currentVal.length} / {meta.charLimit} caracteres
														{isOver ? " · Acima do limite!" : ""}
													</small>
													{isOver && (
														<button
															type="button"
															className="ops-button small danger"
															onClick={() =>
																setPlatformCaptionValue(
																	currentPlat,
																	trimToPlatformLimit(
																		currentVal,
																		meta.charLimit,
																	),
																)
															}
														>
															<Scissors size={12} /> Cortar no limite
														</button>
													)}
												</div>
											</div>
											<textarea
												value={currentVal}
												onChange={(e) =>
													setPlatformCaptionValue(currentPlat, e.target.value)
												}
												placeholder={`Legenda adaptada para ${meta.label} (máx. ${meta.charLimit} caracteres)…`}
												style={{
													minHeight: compact ? 84 : 98,
													borderColor: isOver ? "#ef4444" : undefined,
												}}
											/>
										</div>
									);
								})()}
							</>
						) : (
							<textarea
								placeholder="Selecione ao menos uma rede acima ou escreva sua legenda base…"
								value={baseCaption}
								onChange={(e) => setBaseCaption(e.target.value)}
								style={{ minHeight: compact ? 84 : 98 }}
							/>
						)}
					</div>
				)}
			</div>

			{/* 4. Opções Específicas de Instagram, TikTok, YouTube e Telegram */}
			{(hasInstagram ||
				Boolean(selectedTikTok) ||
				hasYoutube ||
				hasTelegram) && (
				<div className="ops-multi-options-box">
					<strong style={{ fontSize: 12.5 }}>
						Configurações específicas das redes selecionadas
					</strong>

					{hasInstagram && (
						<div className="ops-platform-option-section">
							<div className="ops-row between wrap" style={{ gap: 8 }}>
								<span style={{ fontSize: 12, fontWeight: 600 }}>
									Instagram — Formato
								</span>
								<div className="ops-row wrap" style={{ gap: 6 }}>
									<button
										type="button"
										className={
											"ops-button small" +
											(igContentType === "reel" ? " primary" : "")
										}
										onClick={() => setIgContentType("reel")}
									>
										Reels / Feed
									</button>
									<button
										type="button"
										className={
											"ops-button small" +
											(igContentType === "story" ? " primary" : "")
										}
										onClick={() => setIgContentType("story")}
									>
										Story (até 60s)
									</button>
								</div>
							</div>
							{igContentType === "story" &&
								!selectedIsImage &&
								effectiveDurationSec !== null &&
								effectiveDurationSec > 60 && (
									<small style={{ color: "#fbbf24", fontSize: 11 }}>
										Atenção: este vídeo tem {Math.round(effectiveDurationSec)}s
										e Stories do Instagram aceitam até 60s.
									</small>
								)}
						</div>
					)}

					{selectedTikTok && (
						<div className="ops-platform-option-section">
							<div className="ops-row between wrap" style={{ gap: 8 }}>
								<span style={{ fontSize: 12, fontWeight: 600 }}>
									TikTok — Privacidade e Interações
								</span>
								{tiktokLoading && (
									<small className="ops-row" style={{ gap: 5 }}>
										<LoaderCircle size={12} className="animate-spin" />
										Carregando regras da conta…
									</small>
								)}
							</div>

							{tiktokBlockedByQuota && (
								<div className="ops-alert" style={{ margin: 0 }}>
									Esta conta do TikTok informou que atingiu o limite de envios
									no momento. Desmarque o TikTok ou tente mais tarde.
								</div>
							)}
							{tiktokDurationExceeded && tiktokRules.maxVideoDurationSec && (
								<div className="ops-alert" style={{ margin: 0 }}>
									Duração acima do permitido nesta conta do TikTok: máximo de{" "}
									{tiktokRules.maxVideoDurationSec}s (arquivo atual:{" "}
									{Math.round(effectiveDurationSec || 0)}s).
								</div>
							)}

							<label className="ops-field" style={{ marginBottom: 0 }}>
								Quem pode assistir
								<select
									value={tiktokPrivacy}
									disabled={tiktokLoading}
									onChange={(e) => setTiktokPrivacy(e.target.value)}
								>
									{tiktokRules.privacyLevels.map((opt) => (
										<option key={opt.value} value={opt.value}>
											{opt.label}
										</option>
									))}
								</select>
							</label>

							<div className="ops-row wrap" style={{ gap: "6px 16px" }}>
								<label
									className="ops-check"
									style={{ padding: 0, fontSize: 12 }}
								>
									<input
										type="checkbox"
										disabled={tiktokLoading || tiktokRules.commentDisabled}
										checked={
											!tiktokRules.commentDisabled && tiktokAllowComment
										}
										onChange={(e) => setTiktokAllowComment(e.target.checked)}
									/>
									<span>Permitir comentários</span>
								</label>
								<label
									className="ops-check"
									style={{ padding: 0, fontSize: 12 }}
								>
									<input
										type="checkbox"
										disabled={
											tiktokLoading ||
											tiktokRules.duetDisabled ||
											selectedIsImage
										}
										checked={
											!tiktokRules.duetDisabled &&
											!selectedIsImage &&
											tiktokAllowDuet
										}
										onChange={(e) => setTiktokAllowDuet(e.target.checked)}
									/>
									<span>Permitir Dueto</span>
								</label>
								<label
									className="ops-check"
									style={{ padding: 0, fontSize: 12 }}
								>
									<input
										type="checkbox"
										disabled={
											tiktokLoading ||
											tiktokRules.stitchDisabled ||
											selectedIsImage
										}
										checked={
											!tiktokRules.stitchDisabled &&
											!selectedIsImage &&
											tiktokAllowStitch
										}
										onChange={(e) => setTiktokAllowStitch(e.target.checked)}
									/>
									<span>Permitir Stitch</span>
								</label>
								<label
									className="ops-check"
									style={{ padding: 0, fontSize: 12 }}
								>
									<input
										type="checkbox"
										disabled={tiktokLoading}
										checked={tiktokMadeWithAi}
										onChange={(e) => setTiktokMadeWithAi(e.target.checked)}
									/>
									<span>Conteúdo gerado com IA</span>
								</label>
							</div>
						</div>
					)}

					{hasYoutube && (
						<div className="ops-platform-option-section">
							<div className="ops-grid two">
								<label className="ops-field" style={{ marginBottom: 0 }}>
									<span className="ops-row between">
										<span>Título do Short / Vídeo (obrigatório)</span>
										<small>{youtubeTitle.length}/100</small>
									</span>
									<input
										type="text"
										maxLength={100}
										required
										placeholder="Título do vídeo no YouTube"
										value={youtubeTitle}
										onChange={(e) => {
											youtubeTitleEditedRef.current = true;
											setYoutubeTitle(e.target.value);
										}}
									/>
								</label>
								<label className="ops-field" style={{ marginBottom: 0 }}>
									Privacidade no YouTube
									<select
										value={youtubePrivacy}
										onChange={(e) =>
											setYoutubePrivacy(
												e.target.value as "public" | "unlisted" | "private",
											)
										}
									>
										<option value="public">Público</option>
										<option value="unlisted">Não listado</option>
										<option value="private">Privado</option>
									</select>
								</label>
							</div>
							<label
								className="ops-check"
								style={{ padding: 0, fontSize: 12 }}
							>
								<input
									type="checkbox"
									checked={youtubeMadeForKids}
									onChange={(e) => setYoutubeMadeForKids(e.target.checked)}
								/>
								<span>Conteúdo para crianças</span>
							</label>
						</div>
					)}

					{hasTelegram && (
						<div className="ops-platform-option-section">
							<label className="ops-field" style={{ marginBottom: 0 }}>
								Telegram — Chat ID ou @canal
								<input
									type="text"
									placeholder="@meucanal ou -1001234567890"
									value={telegramChatId}
									onChange={(e) => setTelegramChatId(e.target.value)}
								/>
							</label>
						</div>
					)}
				</div>
			)}

			{/* 5. Publicar Agora ou Agendar no Fuso IANA da Empresa */}
			<div style={{ display: "grid", gap: 10 }}>
				{haMarketing && (
					<p className="ops-diagnostic-note" role={misturaDestinos ? "alert" : "status"}>
						{misturaDestinos
							? "Solicite a revisão do Marketing separadamente dos envios diretos."
							: "A publicação exige aprovação no Marketing. O horário escolhido é apenas uma sugestão."}
					</p>
				)}
				<div className="ops-intake-switch">
					<button
						type="button"
						className={publishMode === "now" ? "active" : ""}
						onClick={() => {
							setCalendarPickedBanner("");
							setPublishMode("now");
						}}
					>
						{haMarketing ? "Sem sugestão de horário" : "Publicar agora"}
					</button>
					<button
						type="button"
						className={publishMode === "schedule" ? "active" : ""}
						onClick={() => setPublishMode("schedule")}
					>
						<CalendarClock
							size={13}
							style={{ display: "inline", marginRight: 5, verticalAlign: -2 }}
						/>
						{haMarketing ? "Sugerir horário" : "Agendar horário"}
					</button>
				</div>

				{publishMode === "schedule" && (
					<div style={{ display: "grid", gap: 8 }}>
						{calendarPickedBanner && (
							<div className="ops-diagnostic-note">
								<CalendarClock size={13} />
								<span>{calendarPickedBanner}</span>
							</div>
						)}
						<label className="ops-field" style={{ marginBottom: 0 }}>
							<span>
								Data e horário no fuso da empresa (<strong>{orgTimeZone}</strong>
								)
							</span>
							<input
								type="datetime-local"
								value={scheduleWhen}
								onChange={(e) => {
									setCalendarPickedBanner("");
									setScheduleWhen(e.target.value);
								}}
							/>
							<small>
								Convertido estritamente no fuso IANA <code>{orgTimeZone}</code>{" "}
								(mínimo de 2 minutos no futuro).
							</small>
						</label>
						{postingSlots.length > 0 && (
							<div className="ops-row wrap" style={{ gap: 6 }}>
								<small style={{ color: "var(--ops-muted)" }}>
									Horários sugeridos:
								</small>
								{postingSlots.map((slot) => {
									const slotValue = nextSlotInTimeZone(slot, orgTimeZone);
									if (!slotValue) return null;
									return (
										<button
											key={slot}
											type="button"
											className={
												"ops-button small" +
												(scheduleWhen === slotValue ? " primary" : "")
											}
											onClick={() => setScheduleWhen(slotValue)}
										>
											{slot}
										</button>
									);
								})}
							</div>
						)}
					</div>
				)}
			</div>

			{error && (
				<div className="ops-alert" role="alert" style={{ margin: 0 }}>
					{error}
				</div>
			)}

			{publishedResult && !compact && (
				<div className="ops-intake-started" style={{ margin: 0 }}>
					<CircleCheckBig size={20} />
					<div style={{ flex: 1 }}>
						<strong>
							{publishedResult.scheduledFor
								? "Agendamento registrado com sucesso!"
								: "Publicação enviada com sucesso!"}
						</strong>
						<span>
							{publishedResult.targets.length}{" "}
							{publishedResult.targets.length === 1
								? "canal recebeu"
								: "canais receberam"}{" "}
							o conteúdo. Confira o status no Calendário Editorial abaixo.
						</span>
						<div
							className="ops-row wrap"
							style={{ gap: 8, marginTop: 8 }}
						>
							{publishedResult.targets
								.filter((t) => Boolean(t.permalink))
								.map((t) => {
									const meta = getUniversalPlatformMeta(t.platform);
									return (
										<a
											key={`${t.platform}-${t.accountId}`}
											className="ops-button small"
											href={t.permalink || "#"}
											target="_blank"
											rel="noreferrer"
										>
											<ExternalLink size={12} /> Abrir post ({meta.shortLabel}) ↗
										</a>
									);
								})}
						</div>
					</div>
				</div>
			)}

			<div className="ops-intake-actions">
				{onCancel && (
					<button
						type="button"
						className="ops-button"
						onClick={onCancel}
					>
						Cancelar
					</button>
				)}
				<button
					type="button"
					className="ops-button primary"
					disabled={
						busy ||
						misturaDestinos ||
						!selectedAsset ||
						totalSelectedTargetsCount === 0 ||
						(Boolean(selectedTikTok) && tiktokLoading) ||
						tiktokBlockedByQuota ||
						tiktokDurationExceeded ||
						overLimitPlatforms.length > 0
					}
					onClick={() => void handleSubmit()}
				>
					<Send size={14} />
					{haMarketing
						? busy ? "Solicitando revisão…" : "Solicitar revisão no Marketing"
						: busy
						? publishMode === "schedule"
							? "Agendando…"
							: "Publicando…"
						: Boolean(selectedTikTok) && tiktokLoading
							? "Verificando regras do TikTok…"
							: publishMode === "schedule"
								? `Agendar em ${totalSelectedTargetsCount} destino(s)`
								: `Publicar agora em ${totalSelectedTargetsCount} destino(s)`}
				</button>
			</div>
		</div>
	);
}
