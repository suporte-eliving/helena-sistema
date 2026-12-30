"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
	AlertTriangle,
	Brain,
	CalendarDays,
	ChartNoAxesCombined,
	Check,
	ChevronDown,
	Clapperboard,
	Download,
	ExternalLink,
	Film,
	LayoutDashboard,
	ListVideo,
	LoaderCircle,
	RefreshCw,
	Send,
	Settings2,
	Share2,
	Sparkles,
} from "lucide-react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@/components/ui/dialog";
import { LanguageToggle } from "@/i18n";
import { ThemeToggle } from "@/components/theme-toggle";
import { useTheme } from "next-themes";
import {
	assetUrl,
	canSendToWhatsapp,
	requestWhatsappSend,
	useWorkspace,
	useWorkspacePolling,
	workspaceRequest,
} from "./client";
import { DEFAULT_APP_ICON_URL, useAppearance } from "./appearance";
import { ContentIntakeButton } from "./content-intake";
import {
	MATON_CONNECT_PLATFORMS,
	PICSART_CONNECT_PLATFORMS,
	cleanMediaTitle,
	extractTikTokCreatorRules,
	formatFriendlySocialDiagnostic,
	formatSocialHandleUniversal,
	getProviderBadgeLabel,
	getUniversalPlatformMeta,
	isImageAsset,
	isVideoAsset,
	matchMatonConnectionsForPlatform,
	openCrmSocialConnections,
	readWorkspaceSocialSnapshot,
	useSocialOAuthWatcher,
	type SocialProviderKind,
	type UniversalSocialPlatform,
	type UniversalSocialSnapshot,
} from "./social-publish-composer";
import type {
	PicsartSocialPlatform,
	PicsartSocialPublishRecord,
	PicsartSocialPublishTarget,
	PicsartSocialStatusSnapshot,
} from "./types";
import "./workspace.css";
import "./intake-queue.css";

export { extractTikTokCreatorRules };

const BASE_PREFIX = (process.env.NEXT_PUBLIC_ESTUDIO_BASE_PATH || "")
	.trim()
	.replace(/\/+$/, "");

const navigation = [
	{ href: "/overview", label: "Visão geral", icon: LayoutDashboard },
	{ href: "/conteudos", label: "Conteúdos", icon: Clapperboard },
	{ href: "/fila", label: "Fila", icon: ListVideo },
	{ href: "/cerebro", label: "Cérebro", icon: Brain },
	{ href: "/projects", label: "Editor", icon: Film },
	{ href: "/agenda", label: "Agenda", icon: CalendarDays },
	{ href: "/insights", label: "Insights", icon: ChartNoAxesCombined },
	{ href: "/configuracoes", label: "Configurações", icon: Settings2 },
];

export interface SocialPlatformMeta {
	platform: UniversalSocialPlatform;
	shortLabel: string;
	label: string;
}

export const PICSART_SOCIAL_PLATFORMS: readonly SocialPlatformMeta[] =
	PICSART_CONNECT_PLATFORMS.map((item) => ({
		platform: item.platform,
		shortLabel: item.shortLabel,
		label: item.label,
	}));

export function getSocialPlatformMeta(
	platform: UniversalSocialPlatform,
): SocialPlatformMeta {
	const meta = getUniversalPlatformMeta(platform);
	return {
		platform: meta.platform,
		shortLabel: meta.shortLabel,
		label: meta.label,
	};
}

export function formatSocialHandle(
	username?: string | null,
	displayName?: string | null,
): string {
	return formatSocialHandleUniversal(username, displayName);
}

export function cleanVideoTitle(rawName?: string | null): string {
	return cleanMediaTitle(rawName);
}

export function socialStatusDisplay(status?: string | null): {
	label: string;
	badgeClass: string;
} {
	const normalized = (status ?? "").trim().toLowerCase();
	if (normalized === "review") return { label: "Em revisão no Marketing", badgeClass: "queued" };
	if (normalized === "draft") return { label: "Rascunho no Marketing", badgeClass: "queued" };
	if (normalized === "unconfirmed") return { label: "Conferir no Marketing", badgeClass: "failed" };
	if (
		["published", "completed", "success", "live", "posted", "done"].includes(
			normalized,
		)
	) {
		return { label: "Publicado", badgeClass: "published" };
	}
	if (["scheduled", "queued"].includes(normalized)) {
		return { label: "Agendado", badgeClass: "scheduled" };
	}
	if (
		["publishing", "processing", "in_progress", "pending", "uploading"].includes(
			normalized,
		)
	) {
		return { label: "Publicando", badgeClass: "queued" };
	}
	if (
		["failed", "error", "rejected", "cancelled", "canceled"].includes(
			normalized,
		)
	) {
		return { label: "Falhou", badgeClass: "failed" };
	}
	return { label: "Processando", badgeClass: "queued" };
}

export interface SocialConnectLinkResult {
	ok: boolean;
	platform: PicsartSocialPlatform;
	authUrl: string | null;
	alreadyConnected?: boolean;
	message?: string;
}

export interface SocialTikTokOptionsResult {
	ok: boolean;
	accountId: string;
	options: Record<string, unknown>;
}

export interface SocialPublishInput {
	assetId: string;
	caption: string;
	captionsByPlatform?: Record<string, string>;
	targets: PicsartSocialPublishTarget[];
	scheduledFor?: string | null;
	timezone?: string;
}

export interface SocialPublishResponse {
	ok: boolean;
	publication: PicsartSocialPublishRecord;
}

export function workspaceAction(
	action: "social_accounts",
	payload?: { force?: boolean },
): Promise<
	| PicsartSocialStatusSnapshot
	| { ok: boolean; social: PicsartSocialStatusSnapshot }
>;
export function workspaceAction(
	action: "social_connect_link",
	payload: {
		platform: PicsartSocialPlatform | string;
		provider?: SocialProviderKind;
	},
): Promise<SocialConnectLinkResult>;
export function workspaceAction(
	action: "social_disconnect",
	payload: { accountId: string },
): Promise<{ ok: boolean; social: PicsartSocialStatusSnapshot }>;
export function workspaceAction(
	action: "social_tiktok_options",
	payload: { accountId: string; mediaType?: "video" | "photo" },
): Promise<SocialTikTokOptionsResult>;
export function workspaceAction(
	action: "social_publish",
	payload: SocialPublishInput,
): Promise<SocialPublishResponse>;
export function workspaceAction(
	action: "social_post_status",
	payload: { publicationId: string },
): Promise<SocialPublishResponse>;
export function workspaceAction(
	action: "social_delete_record",
	payload: { publicationId: string },
): Promise<{ ok: boolean }>;
export function workspaceAction<T = unknown>(
	action: string,
	payload?: object,
): Promise<T> {
	return workspaceRequest<T>({
		action,
		...(payload ? (payload as Record<string, unknown>) : {}),
	});
}

const SHELL_SOCIAL_STYLES = `
.operations {
	--ops-social-surface: #ffffff;
	--ops-social-row-bg: #f5faf4;
	--ops-social-row-hover: #eaf3e6;
}
.dark .operations {
	--ops-social-surface: #0e1510;
	--ops-social-row-bg: #131d16;
	--ops-social-row-hover: #19261d;
}
.ops-social-menu-wrap {
	position: relative;
}
.ops-social-trigger {
	display: inline-flex;
	align-items: center;
	gap: 8px;
	padding: 6px 11px 6px 8px;
	border: 1px solid var(--ops-border);
	border-radius: 13px;
	background: var(--ops-elevated);
	color: var(--ops-text);
	font: inherit;
	font-size: 12px;
	font-weight: 600;
	line-height: 1.2;
	transition: border-color 0.15s ease, background 0.15s ease;
	max-width: 330px;
}
.ops-social-trigger:hover,
.ops-social-trigger[aria-expanded="true"] {
	border-color: color-mix(in srgb, var(--ops-lime) 65%, var(--ops-border));
	background: var(--ops-hover);
}
.ops-social-badges {
	display: inline-flex;
	align-items: center;
	gap: 4px;
	flex: 0 0 auto;
}
.ops-social-pill {
	display: inline-grid;
	place-items: center;
	min-width: 24px;
	height: 24px;
	padding: 0 5px;
	border-radius: 8px;
	background: color-mix(in srgb, var(--ops-lime) 18%, var(--ops-active));
	border: 1px solid color-mix(in srgb, var(--ops-lime) 42%, var(--ops-border));
	color: var(--ops-lime);
	font-size: 10px;
	font-weight: 800;
	letter-spacing: 0.3px;
}
.ops-social-pill.neutral {
	background: var(--ops-active);
	border-color: var(--ops-border);
	color: var(--ops-muted);
}
.ops-social-pill.wa {
	background: rgba(34, 197, 94, 0.15);
	border-color: rgba(34, 197, 94, 0.4);
	color: #4ade80;
}
.ops-social-trigger-text {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.ops-social-popover {
	position: absolute;
	top: calc(100% + 8px);
	right: 0;
	width: 368px;
	max-width: calc(100vw - 24px);
	max-height: min(680px, calc(100dvh - 104px));
	overflow-y: auto;
	z-index: 90;
	padding: 14px;
	border: 1px solid var(--ops-border);
	border-radius: 16px;
	background: var(--ops-social-surface, #0e1510);
	color: var(--ops-text);
	box-shadow: 0 24px 60px rgba(0, 0, 0, 0.42);
	display: grid;
	gap: 10px;
}
.ops-social-channel-list {
	display: grid;
	gap: 6px;
}
.ops-social-channel-row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	width: 100%;
	padding: 8px 10px;
	border: 1px solid var(--ops-border);
	border-radius: 11px;
	background: var(--ops-social-row-bg);
	color: var(--ops-text);
	text-align: left;
	font: inherit;
	transition: border-color 0.15s ease, background 0.15s ease;
}
button.ops-social-channel-row:hover {
	border-color: color-mix(in srgb, var(--ops-lime) 55%, var(--ops-border));
	background: var(--ops-social-row-hover);
}
.ops-social-channel-info {
	display: flex;
	align-items: center;
	gap: 9px;
	min-width: 0;
	flex: 1;
}
.ops-social-channel-copy {
	min-width: 0;
	display: grid;
	gap: 1px;
}
.ops-social-channel-copy strong {
	font-size: 12px;
	font-weight: 650;
	line-height: 1.25;
}
.ops-social-channel-copy small {
	font-size: 11px;
	color: var(--ops-muted);
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.ops-social-status-active {
	display: inline-flex;
	align-items: center;
	gap: 4px;
	padding: 3px 8px;
	border-radius: 999px;
	background: rgba(185, 244, 67, 0.14);
	border: 1px solid rgba(185, 244, 67, 0.4);
	color: var(--ops-lime);
	font-size: 10px;
	font-weight: 700;
	flex: 0 0 auto;
}
.ops-multi-account-grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
	gap: 8px;
}
.ops-multi-account-chip {
	display: flex;
	align-items: center;
	gap: 9px;
	padding: 10px 12px;
	border: 1px solid var(--ops-border);
	border-radius: 12px;
	background: var(--ops-elevated);
	color: var(--ops-text);
	font: inherit;
	text-align: left;
	transition: border-color 0.15s ease, background 0.15s ease;
}
.ops-multi-account-chip.selected {
	border-color: color-mix(in srgb, var(--ops-lime) 75%, var(--ops-border));
	background: color-mix(in srgb, var(--ops-lime) 11%, var(--ops-elevated));
}
.ops-multi-options-box {
	display: grid;
	gap: 14px;
	padding: 14px;
	border: 1px solid var(--ops-border);
	border-radius: 13px;
	background: var(--ops-elevated);
}
@media (max-width: 800px) {
	.ops-social-trigger {
		max-width: 215px;
		padding: 6px 9px;
	}
	.ops-social-popover {
		right: 0;
		width: min(360px, calc(100vw - 24px));
	}
}
`;

export function OperationsShell({ children }: { children: React.ReactNode }) {
	useWorkspacePolling();
	const router = useRouter();
	const pathname = usePathname();
	const [isEmbedded, setIsEmbedded] = useState(false);
	const { data, error, accountId, selectAccount } = useWorkspace();
	const appearance = useAppearance();
	const { resolvedTheme } = useTheme();

	const [openSocialMenu, setOpenSocialMenu] = useState(false);
	const [refreshingSocial, setRefreshingSocial] = useState(false);
	const [connectingKey, setConnectingKey] = useState<string | null>(null);
	const [socialConnectHint, setSocialConnectHint] = useState("");
	const [socialError, setSocialError] = useState("");
	const [localSocialSnap, setLocalSocialSnap] =
		useState<UniversalSocialSnapshot | null>(null);
	const [openWhatsappModal, setOpenWhatsappModal] = useState(false);
	const [selectedWhatsappAssetId, setSelectedWhatsappAssetId] = useState("");
	const socialMenuRef = useRef<HTMLDivElement | null>(null);

	const {
		isWatching,
		watchingPlatform,
		syncing: oauthSyncing,
		latestSnapshot,
		startWatching,
		triggerSyncNow,
	} = useSocialOAuthWatcher({
		onSynced: (snap) => {
			setLocalSocialSnap(snap);
			setSocialConnectHint("");
		},
	});

	useEffect(() => {
		if (typeof window !== "undefined") {
			setIsEmbedded(window.self !== window.top);
		}
	}, []);

	useEffect(() => {
		setOpenSocialMenu(false);
	}, [pathname]);

	useEffect(() => {
		if (!openSocialMenu) return;
		const handlePointerDown = (event: MouseEvent) => {
			if (
				socialMenuRef.current &&
				event.target instanceof Node &&
				!socialMenuRef.current.contains(event.target)
			) {
				setOpenSocialMenu(false);
			}
		};
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setOpenSocialMenu(false);
			}
		};
		document.addEventListener("mousedown", handlePointerDown);
		document.addEventListener("keydown", handleKeyDown);
		return () => {
			document.removeEventListener("mousedown", handlePointerDown);
			document.removeEventListener("keydown", handleKeyDown);
		};
	}, [openSocialMenu]);

	useEffect(() => {
		if (typeof window !== "undefined" && window.self !== window.top) {
			window.parent.postMessage(
				{ type: "estudio:route-change", pathname },
				window.location.origin,
			);
		}
	}, [pathname]);

	useEffect(() => {
		if (typeof window === "undefined") return;
		const onMessage = (event: MessageEvent) => {
			if (event.origin !== window.location.origin) return;
			if (
				event.data?.type === "estudio:navigate" &&
				typeof event.data.href === "string"
			) {
				const rawHref = event.data.href.trim();
				if (!rawHref.startsWith("/")) return;
				const nextHref =
					BASE_PREFIX &&
					(rawHref === BASE_PREFIX || rawHref.startsWith(`${BASE_PREFIX}/`))
						? rawHref.slice(BASE_PREFIX.length) || "/"
						: rawHref;
				router.push(nextHref);
			}
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, [router]);

	const socialSnapshot = useMemo(
		() =>
			readWorkspaceSocialSnapshot(
				data,
				localSocialSnap ?? latestSnapshot ?? undefined,
			),
		[data, localSocialSnap, latestSnapshot],
	);

	const allSocialAccounts = socialSnapshot.accounts;
	const metaAccounts = useMemo(() => data?.accounts ?? [], [data?.accounts]);
	const metaConnectedAccounts = useMemo(
		() => metaAccounts.filter((acc) => acc.status === "connected"),
		[metaAccounts],
	);

	const connectedSummary = useMemo(() => {
		const badges: string[] = [];
		const addBadge = (shortLabel: string) => {
			if (!badges.includes(shortLabel)) badges.push(shortLabel);
		};
		for (const acc of allSocialAccounts) {
			addBadge(getUniversalPlatformMeta(acc.platform).shortLabel);
		}
		const igHandles = new Set(
			allSocialAccounts
				.filter((acc) => acc.platform === "instagram")
				.map((acc) => acc.username.trim().replace(/^@+/, "").toLowerCase())
				.filter(Boolean),
		);
		let extraMetaConnected = 0;
		for (const metaAcc of metaConnectedAccounts) {
			addBadge("IG");
			const normalized = metaAcc.username
				.trim()
				.replace(/^@+/, "")
				.toLowerCase();
			if (!normalized || !igHandles.has(normalized)) {
				extraMetaConnected += 1;
			}
		}
		const totalChannels = allSocialAccounts.length + extraMetaConnected;
		const primaryHandle =
			formatSocialHandleUniversal(
				allSocialAccounts[0]?.username,
				allSocialAccounts[0]?.displayName,
			) || formatSocialHandleUniversal(metaConnectedAccounts[0]?.username);

		return {
			totalChannels,
			badges,
			primaryHandle,
		};
	}, [allSocialAccounts, metaConnectedAccounts]);

	const extraCrmAccounts = useMemo(() => {
		const catalogIds = new Set([
			...PICSART_CONNECT_PLATFORMS.map((m) => m.platform),
			...MATON_CONNECT_PLATFORMS.map((m) => m.platform),
		]);
		return allSocialAccounts.filter((acc) => !catalogIds.has(acc.platform));
	}, [allSocialAccounts]);

	const whatsappMediaAssets = useMemo(() => {
		const assets = data?.assets ?? [];
		const exportsFirst = assets.filter((a) => a.kind === "export");
		const sourcesReady = assets.filter(
			(a) => a.kind === "source" && (isVideoAsset(a) || isImageAsset(a)),
		);
		return [...exportsFirst, ...sourcesReady];
	}, [data?.assets]);

	useEffect(() => {
		if (!selectedWhatsappAssetId && whatsappMediaAssets[0]?.id) {
			setSelectedWhatsappAssetId(whatsappMediaAssets[0].id);
		}
	}, [selectedWhatsappAssetId, whatsappMediaAssets]);

	async function handleRefreshSocialAccounts() {
		setRefreshingSocial(true);
		setSocialError("");
		try {
			await triggerSyncNow(true);
			setSocialConnectHint("");
		} catch (err) {
			setSocialError(
				err instanceof Error
					? err.message
					: "Não foi possível atualizar os canais sociais.",
			);
		} finally {
			setRefreshingSocial(false);
		}
	}

	async function handleConnectSocialPlatform(
		platform: UniversalSocialPlatform,
		provider: SocialProviderKind,
	) {
		const key = `${provider}:${platform}`;
		setConnectingKey(key);
		setSocialError("");
		try {
			const res = await workspaceAction("social_connect_link", {
				platform,
				provider,
			});
			if (res.alreadyConnected) {
				await triggerSyncNow(true);
				setSocialConnectHint("Canal já conectado! Lista sincronizada.");
				return;
			}
			if (res.authUrl && typeof window !== "undefined") {
				window.open(res.authUrl, "_blank", "noopener,noreferrer");
				startWatching(platform);
				setSocialConnectHint(
					"Conclua a autorização na guia aberta — a conta aparecerá ativa automaticamente quando você voltar!",
				);
				return;
			}
			if (res.message) {
				setSocialConnectHint(res.message);
			}
		} catch (err) {
			setSocialError(
				err instanceof Error
					? err.message
					: "Não foi possível gerar o link de autorização.",
			);
		} finally {
			setConnectingKey(null);
		}
	}

	function handleOpenWhatsappModal() {
		setOpenSocialMenu(false);
		const firstItem = whatsappMediaAssets[0];
		if (canSendToWhatsapp() && firstItem && whatsappMediaAssets.length === 1) {
			requestWhatsappSend({
				assetId: firstItem.id,
				assetName: firstItem.name,
			});
			return;
		}
		setOpenWhatsappModal(true);
	}

	const brandLogo =
		resolvedTheme === "dark"
			? appearance.logoDark || appearance.logoLight
			: appearance.logoLight || appearance.logoDark;
	const active = navigation.find((item) => item.href === pathname);

	function renderConnectableRow(
		platform: UniversalSocialPlatform,
		shortLabel: string,
		label: string,
		provider: SocialProviderKind,
	) {
		const matching = allSocialAccounts.filter(
			(acc) => acc.platform === platform,
		);
		const primaryAcc = matching[0];
		const matonMatches = matchMatonConnectionsForPlatform(
			socialSnapshot.matonConnections,
			platform,
		);
		const friendlyDiag = formatFriendlySocialDiagnostic(
			platform,
			primaryAcc?.diagnostic || matonMatches[0]?.diagnostic,
			matonMatches[0]?.status,
		);

		if (primaryAcc) {
			const handle =
				formatSocialHandleUniversal(
					primaryAcc.username,
					primaryAcc.displayName,
				) || "Conta conectada";
			const extraCount = matching.length - 1;
			const originBadge = getProviderBadgeLabel(primaryAcc.provider || provider);
			return (
				<div key={`${provider}-${platform}`} style={{ display: "grid", gap: 4 }}>
					<button
						type="button"
						className="ops-social-channel-row"
						onClick={() => {
							setOpenSocialMenu(false);
							router.push("/agenda");
						}}
					>
						<span className="ops-social-channel-info">
							<span className="ops-social-badge" data-platform={platform}>
								{shortLabel}
							</span>
							<span className="ops-social-channel-copy">
								<strong className="ops-row" style={{ gap: 5 }}>
									<span>{label}</span>
									<span className="ops-provider-tag">{originBadge}</span>
								</strong>
								<small>
									{handle}
									{extraCount > 0 ? ` (+${extraCount})` : ""}
								</small>
							</span>
						</span>
						<span className="ops-social-status-active">
							<Check size={11} /> Ativa
						</span>
					</button>
					{friendlyDiag && (
						<div className="ops-diagnostic-note" style={{ fontSize: 10.5 }}>
							<AlertTriangle size={12} />
							<span>{friendlyDiag}</span>
						</div>
					)}
				</div>
			);
		}

		const key = `${provider}:${platform}`;
		const isConnecting = connectingKey === key;
		return (
			<div key={`${provider}-${platform}`} style={{ display: "grid", gap: 4 }}>
				<div className="ops-social-channel-row">
					<span className="ops-social-channel-info">
						<span className="ops-social-badge" data-platform={platform}>
							{shortLabel}
						</span>
						<span className="ops-social-channel-copy">
							<strong className="ops-row" style={{ gap: 5 }}>
								<span>{label}</span>
								<span className="ops-provider-tag">
									{getProviderBadgeLabel(provider)}
								</span>
							</strong>
							<small>
								{friendlyDiag ? "Ação pendente na conta" : "Não conectada"}
							</small>
						</span>
					</span>
					<button
						type="button"
						className="ops-button small"
						disabled={Boolean(connectingKey)}
						onClick={() =>
							void handleConnectSocialPlatform(platform, provider)
						}
					>
						<ExternalLink size={11} />
						{isConnecting
							? "Abrindo…"
							: matonMatches.length > 0
								? "Reconectar"
								: "Conectar"}
					</button>
				</div>
				{friendlyDiag && (
					<div className="ops-diagnostic-note" style={{ fontSize: 10.5 }}>
						<AlertTriangle size={12} />
						<span>{friendlyDiag}</span>
					</div>
				)}
			</div>
		);
	}

	return (
		<div
			className="operations ops-shell"
			style={isEmbedded ? { gridTemplateColumns: "1fr" } : undefined}
		>
			<style>{SHELL_SOCIAL_STYLES}</style>
			{!isEmbedded && (
				<aside className="ops-sidebar">
					<Link href="/overview" className="ops-brand">
						{brandLogo ? (
							<img src={brandLogo} alt={appearance.productName} />
						) : (
							<>
								<img
									className="ops-brand-icon"
									src={appearance.appIcon || DEFAULT_APP_ICON_URL}
									alt=""
								/>
								<strong>{appearance.productName}</strong>
							</>
						)}
					</Link>
					<div className="ops-overline">SEU ESTÚDIO DE CONTEÚDO</div>
					<nav aria-label="Menu principal">
						{navigation.map(({ href, label, icon: Icon }, index) => (
							<Link
								key={href}
								href={href}
								className={pathname === href ? "active" : ""}
								aria-current={pathname === href ? "page" : undefined}
							>
								<Icon size={18} />
								<span>{label}</span>
								<small>{String(index + 1).padStart(2, "0")}</small>
							</Link>
						))}
					</nav>
					<div className="ops-sidebar-foot">
						<span
							className={
								data?.scheduler.active && data?.settings.schedulerEnabled
									? "ops-dot"
									: "ops-dot off"
							}
						/>
						{data?.scheduler.active && data?.settings.schedulerEnabled
							? "Agendador ativo"
							: "Agendador pausado"}
						<p>
							Dados neste servidor.
							<br />
							Mantenha o servidor ligado para publicar.
						</p>
					</div>
				</aside>
			)}
			<div className="ops-main">
				<header className="ops-header">
					<div>
						<div className="ops-overline">OPERAÇÃO DE CONTEÚDO</div>
						<h1>
							{active?.label || appearance.productName || "Estúdio de Conteúdo"}
						</h1>
					</div>
					<div className="ops-header-actions">
						<LanguageToggle />
						<ThemeToggle />

						<div className="ops-social-menu-wrap" ref={socialMenuRef}>
							<button
								type="button"
								className="ops-social-trigger"
								aria-haspopup="dialog"
								aria-expanded={openSocialMenu}
								aria-label="Canais de publicação e redes sociais"
								onClick={() => setOpenSocialMenu((prev) => !prev)}
							>
								{connectedSummary.totalChannels > 0 ? (
									<>
										<span className="ops-social-badges">
											{connectedSummary.badges.slice(0, 3).map((sigla) => (
												<span key={sigla} className="ops-social-pill">
													{sigla}
												</span>
											))}
											{connectedSummary.badges.length > 3 && (
												<span className="ops-social-pill neutral">
													+{connectedSummary.badges.length - 3}
												</span>
											)}
										</span>
										<span className="ops-social-trigger-text">
											{connectedSummary.primaryHandle
												? `${connectedSummary.primaryHandle} · `
												: ""}
											{connectedSummary.totalChannels}{" "}
											{connectedSummary.totalChannels === 1 ? "rede" : "redes"}
										</span>
									</>
								) : (
									<>
										<span className="ops-social-pill neutral">
											<Share2 size={13} />
										</span>
										<span className="ops-social-trigger-text">
											Redes sociais · Conectar
										</span>
									</>
								)}
								<ChevronDown
									size={14}
									style={{
										opacity: 0.7,
										flex: "0 0 auto",
										transform: openSocialMenu ? "rotate(180deg)" : undefined,
										transition: "transform 0.15s ease",
									}}
								/>
							</button>

							{openSocialMenu && (
								<div
									className="ops-social-popover"
									role="dialog"
									aria-label="Canais de Publicação"
								>
									<div
										className="ops-row between"
										style={{
											paddingBottom: 8,
											borderBottom: "1px solid var(--ops-border)",
										}}
									>
										<strong style={{ fontSize: 13 }}>
											Canais de Publicação
										</strong>
										<button
											type="button"
											className="ops-button small"
											disabled={refreshingSocial || oauthSyncing}
											onClick={() => void handleRefreshSocialAccounts()}
										>
											<RefreshCw
												size={12}
												className={
													refreshingSocial || oauthSyncing
														? "animate-spin"
														: undefined
												}
											/>
											{refreshingSocial || oauthSyncing
												? "Atualizando…"
												: "Atualizar"}
										</button>
									</div>

									{isWatching && (
										<div className="ops-oauth-watch-banner" role="status">
											<LoaderCircle size={13} className="animate-spin" />
											<span>
												Aguardando OAuth
												{watchingPlatform
													? ` (${getUniversalPlatformMeta(watchingPlatform).label})`
													: ""}{" "}
												— atualiza sozinho ao voltar!
											</span>
										</div>
									)}

									{socialConnectHint && !isWatching && (
										<div className="ops-oauth-watch-banner">
											<Check size={13} />
											<span>{socialConnectHint}</span>
										</div>
									)}

									{socialError && (
										<div
											className="ops-alert"
											role="alert"
											style={{ margin: 0, padding: "8px 10px", fontSize: 11 }}
										>
											{socialError}
										</div>
									)}

									<div className="ops-social-channel-list">
										{PICSART_CONNECT_PLATFORMS.map((meta) =>
											renderConnectableRow(
												meta.platform,
												meta.shortLabel,
												meta.label,
												"picsart",
											),
										)}
									</div>

									<div
										style={{
											paddingTop: 8,
											borderTop: "1px solid var(--ops-border)",
											display: "grid",
											gap: 6,
										}}
									>
										<span
											style={{
												fontSize: 10,
												fontWeight: 700,
												letterSpacing: 0.6,
												color: "var(--ops-muted)",
												textTransform: "uppercase",
											}}
										>
											Redes Empresariais (Maton OAuth)
										</span>
										<div className="ops-social-channel-list">
											{MATON_CONNECT_PLATFORMS.map((meta) =>
												renderConnectableRow(
													meta.platform,
													meta.shortLabel,
													meta.label,
													"maton",
												),
											)}
										</div>
									</div>

									{extraCrmAccounts.length > 0 && (
										<div
											style={{
												paddingTop: 8,
												borderTop: "1px solid var(--ops-border)",
												display: "grid",
												gap: 6,
											}}
										>
											<span
												style={{
													fontSize: 10,
													fontWeight: 700,
													letterSpacing: 0.6,
													color: "var(--ops-muted)",
													textTransform: "uppercase",
												}}
											>
												Canais Extras do CRM
											</span>
											<div className="ops-social-channel-list">
												{extraCrmAccounts.map((acc) => {
													const meta = getUniversalPlatformMeta(acc.platform);
													return (
														<button
															key={acc.accountId}
															type="button"
															className="ops-social-channel-row"
															onClick={() => {
																setOpenSocialMenu(false);
																router.push("/agenda");
															}}
														>
															<span className="ops-social-channel-info">
																<span
																	className="ops-social-badge"
																	data-platform={acc.platform}
																>
																	{meta.shortLabel}
																</span>
																<span className="ops-social-channel-copy">
																	<strong className="ops-row" style={{ gap: 5 }}>
																		<span>{meta.label}</span>
																		<span className="ops-provider-tag">
																			{getProviderBadgeLabel(acc.provider)}
																		</span>
																	</strong>
																	<small>
																		{formatSocialHandleUniversal(
																			acc.username,
																			acc.displayName,
																		) || meta.label}
																	</small>
																</span>
															</span>
															<span className="ops-social-status-active">
																<Check size={11} /> Ativa
															</span>
														</button>
													);
												})}
											</div>
										</div>
									)}

									{metaAccounts.length > 0 && (
										<div
											style={{
												paddingTop: 8,
												borderTop: "1px solid var(--ops-border)",
												display: "grid",
												gap: 6,
											}}
										>
											<span
												style={{
													fontSize: 10,
													fontWeight: 700,
													letterSpacing: 0.6,
													color: "var(--ops-muted)",
													textTransform: "uppercase",
												}}
											>
												Conta para Insights Meta
											</span>
											<div style={{ display: "grid", gap: 4 }}>
												{metaAccounts.map((acc) => {
													const selected = acc.id === accountId;
													return (
														<button
															key={acc.id}
															type="button"
															className="ops-social-channel-row"
															style={
																selected
																	? {
																			borderColor:
																				"color-mix(in srgb, var(--ops-lime) 65%, var(--ops-border))",
																		}
																	: undefined
															}
															onClick={() => selectAccount(acc.id)}
														>
															<span className="ops-social-channel-info">
																<span
																	className={
																		selected
																			? "ops-social-pill"
																			: "ops-social-pill neutral"
																	}
																>
																	IG
																</span>
																<span className="ops-social-channel-copy">
																	<strong>
																		{formatSocialHandle(acc.username)}
																	</strong>
																	<small>
																		{acc.status === "connected"
																			? "Meta Graph conectado"
																			: "Validar token"}
																	</small>
																</span>
															</span>
															{selected && (
																<span className="ops-social-status-active">
																	Em uso
																</span>
															)}
														</button>
													);
												})}
											</div>
										</div>
									)}

									<div
										style={{
											paddingTop: 8,
											borderTop: "1px solid var(--ops-border)",
										}}
									>
										<div className="ops-social-channel-row">
											<span className="ops-social-channel-info">
												<span className="ops-social-pill wa">WA</span>
												<span className="ops-social-channel-copy">
													<strong>WhatsApp (CRM)</strong>
													<small>Conversas ativas no CRM</small>
												</span>
											</span>
											<button
												type="button"
												className="ops-button small"
												onClick={handleOpenWhatsappModal}
											>
												<Send size={11} /> Enviar mídia
											</button>
										</div>
									</div>

									<div
										style={{
											paddingTop: 8,
											borderTop: "1px solid var(--ops-border)",
											display: "grid",
											gap: 6,
										}}
									>
										<button
											type="button"
											className="ops-button small"
											style={{ width: "100%", justifyContent: "space-between" }}
											onClick={() => {
												setOpenSocialMenu(false);
												openCrmSocialConnections();
											}}
										>
											<span>Conexões → Redes Sociais do CRM</span>
											<ExternalLink size={12} />
										</button>
										<button
											type="button"
											className="ops-button small"
											style={{ width: "100%", justifyContent: "space-between" }}
											onClick={() => {
												setOpenSocialMenu(false);
												router.push("/configuracoes?tab=social");
											}}
										>
											<span>Gerenciar todas em Configurações</span>
											<span>→</span>
										</button>
									</div>
								</div>
							)}
						</div>

						<ContentIntakeButton label="Novo conteúdo" />
					</div>
				</header>
				{error && (
					<div className="ops-alert" role="alert">
						{error}
					</div>
				)}
				{data?.scheduler.error && (
					<div className="ops-alert" role="alert">
						{data.scheduler.error}
					</div>
				)}
				{children}
			</div>

			<Dialog
				open={openWhatsappModal}
				onOpenChange={(next) => setOpenWhatsappModal(next)}
			>
				<DialogContent className="operations ops-intake-modal">
					<div className="ops-intake-body">
						<div>
							<div className="ops-overline">WHATSAPP · CRM</div>
							<DialogTitle style={{ marginTop: 4 }}>
								Enviar mídia pelo WhatsApp
							</DialogTitle>
							<DialogDescription style={{ marginTop: 4 }}>
								Escolha um vídeo ou imagem pronta para abrir o disparo na
								conversa do CRM, agendar pela Agenda ou baixar o arquivo final.
							</DialogDescription>
						</div>

						{whatsappMediaAssets.length > 0 ? (
							<>
								<label className="ops-field" style={{ marginBottom: 0 }}>
									Arquivo disponível
									<select
										value={selectedWhatsappAssetId}
										onChange={(e) => setSelectedWhatsappAssetId(e.target.value)}
									>
										{whatsappMediaAssets.map((item) => (
											<option key={item.id} value={item.id}>
												{item.name}
												{isImageAsset(item)
													? " (Imagem)"
													: item.kind === "export"
														? " (Exportação pronta)"
														: " (Original)"}
											</option>
										))}
									</select>
								</label>

								{!canSendToWhatsapp() && (
									<p className="ops-muted" style={{ margin: 0 }}>
										Você também pode enviar ou agendar para múltiplas conversas
										do WhatsApp direto pelo Compositor na Agenda.
									</p>
								)}

								<div className="ops-intake-actions">
									{selectedWhatsappAssetId && (
										<a
											className="ops-button"
											href={assetUrl(selectedWhatsappAssetId)}
											download={
												whatsappMediaAssets.find(
													(v) => v.id === selectedWhatsappAssetId,
												)?.name
											}
										>
											<Download size={14} /> Baixar arquivo
										</a>
									)}
									<button
										type="button"
										className="ops-button"
										onClick={() => {
											setOpenWhatsappModal(false);
											router.push(
												selectedWhatsappAssetId
													? `/agenda?asset=${encodeURIComponent(selectedWhatsappAssetId)}`
													: "/agenda",
											);
										}}
									>
										Agendar na Agenda
									</button>
									{canSendToWhatsapp() && selectedWhatsappAssetId && (
										<button
											type="button"
											className="ops-button primary"
											onClick={() => {
												const chosen = whatsappMediaAssets.find(
													(v) => v.id === selectedWhatsappAssetId,
												);
												if (!chosen) return;
												setOpenWhatsappModal(false);
												requestWhatsappSend({
													assetId: chosen.id,
													assetName: chosen.name,
												});
											}}
										>
											<Send size={14} /> Escolher conversa no CRM
										</button>
									)}
								</div>
							</>
						) : (
							<div style={{ display: "grid", gap: 12 }}>
								<p className="ops-muted" style={{ margin: 0 }}>
									Ainda não há vídeos ou imagens prontas no acervo desta
									organização. Envie ou exporte um conteúdo em Conteúdos
									primeiro.
								</p>
								<div className="ops-intake-actions">
									<button
										type="button"
										className="ops-button primary"
										onClick={() => {
											setOpenWhatsappModal(false);
											router.push("/conteudos");
										}}
									>
										Ir para Conteúdos
									</button>
								</div>
							</div>
						)}
					</div>
				</DialogContent>
			</Dialog>
		</div>
	);
}

export function EmptyPanel({
	title,
	text,
	children,
}: {
	title: string;
	text: string;
	children?: React.ReactNode;
}) {
	return (
		<div className="ops-empty">
			<Sparkles size={25} />
			<h3>{title}</h3>
			<p>{text}</p>
			{children}
		</div>
	);
}
