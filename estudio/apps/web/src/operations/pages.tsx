"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
	ArrowUpRight,
	CalendarDays,
	ChevronLeft,
	ChevronRight,
	ExternalLink,
	List,
	Plus,
	RefreshCw,
	Share2,
	Sparkles,
	Trash2,
} from "lucide-react";
import {
	EmptyPanel,
	OperationsShell,
	formatSocialHandle,
	socialStatusDisplay,
	workspaceAction,
} from "./shell";
import {
	assetUrl,
	statusLabel,
	uploadAsset,
	useWorkspace,
	workspaceRequest,
} from "./client";
import { ContentIntakeButton } from "./content-intake";
import { formatWhen, TaskChips, TaskThumbnail } from "./task-card";
import {
	SocialPublishComposer,
	getUniversalPlatformMeta,
	nextSlotInTimeZone,
	openCrmSocialConnections,
	readWorkspaceSocialSnapshot,
	resolveSafeTimeZone,
	zonedDateKey,
	zonedLocalToUtcIso,
} from "./social-publish-composer";
import type {
	InstagramInsights,
	PicsartSocialPublishRecord,
	Publication,
	PublicationProposal,
} from "./types";

function formatDate({
	value,
	timeZone = "America/Sao_Paulo",
}: {
	value: string;
	timeZone?: string;
}) {
	return new Intl.DateTimeFormat("pt-BR", {
		timeZone: resolveSafeTimeZone(timeZone),
		dateStyle: "short",
		timeStyle: "short",
	}).format(new Date(value));
}

function formatTimeOnly(value: string, timeZone: string): string {
	const d = new Date(value);
	if (!Number.isFinite(d.getTime())) return "--:--";
	return new Intl.DateTimeFormat("pt-BR", {
		timeZone: resolveSafeTimeZone(timeZone),
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(d);
}

function Metric({
	label,
	value,
	note,
}: {
	label: string;
	value: number | string | null | undefined;
	note: string;
}) {
	return (
		<div className="ops-card ops-metric">
			<span>{label}</span>
			<strong>
				{typeof value === "number"
					? value.toLocaleString("pt-BR")
					: (value ?? "—")}
			</strong>
			<small>{note}</small>
		</div>
	);
}

function nextFullHourIso() {
	const next = new Date(Date.now() + 60 * 60_000);
	next.setMinutes(0, 0, 0);
	if (next.getTime() <= Date.now() + 5 * 60_000) {
		next.setHours(next.getHours() + 1);
	}
	return next.toISOString();
}

/* ─── Utilitários de Calendário Civil (Seg–Dom) ────────────────────────────── */

const WEEKDAY_HEADERS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];

function parseDateKeyToUtcNoon(dateKey: string): Date {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
	if (!m) return new Date();
	return new Date(
		Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0),
	);
}

function formatUtcDateKey(d: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function addDaysToDateKey(dateKey: string, deltaDays: number): string {
	const d = parseDateKeyToUtcNoon(dateKey);
	d.setUTCDate(d.getUTCDate() + deltaDays);
	return formatUtcDateKey(d);
}

function addMonthsToDateKey(dateKey: string, deltaMonths: number): string {
	const d = parseDateKeyToUtcNoon(dateKey);
	d.setUTCDate(1);
	d.setUTCMonth(d.getUTCMonth() + deltaMonths);
	return formatUtcDateKey(d);
}

function startOfWeekMondayKey(dateKey: string): string {
	const d = parseDateKeyToUtcNoon(dateKey);
	const dow = d.getUTCDay(); // 0 = Dom, 1 = Seg ... 6 = Sáb
	const diffToMonday = dow === 0 ? -6 : 1 - dow;
	d.setUTCDate(d.getUTCDate() + diffToMonday);
	return formatUtcDateKey(d);
}

function buildWeekDays(anchorDateKey: string): Array<{
	dateKey: string;
	dayNumber: number;
	inCurrentMonth: boolean;
}> {
	const start = startOfWeekMondayKey(anchorDateKey);
	const anchorMonth = anchorDateKey.slice(0, 7);
	const days: Array<{
		dateKey: string;
		dayNumber: number;
		inCurrentMonth: boolean;
	}> = [];
	for (let i = 0; i < 7; i++) {
		const key = addDaysToDateKey(start, i);
		days.push({
			dateKey: key,
			dayNumber: Number(key.slice(8, 10)),
			inCurrentMonth: key.startsWith(anchorMonth),
		});
	}
	return days;
}

function buildMonthGridDays(anchorDateKey: string): Array<{
	dateKey: string;
	dayNumber: number;
	inCurrentMonth: boolean;
}> {
	const firstOfMonth = `${anchorDateKey.slice(0, 7)}-01`;
	const gridStart = startOfWeekMondayKey(firstOfMonth);
	const targetMonth = anchorDateKey.slice(0, 7);

	const days: Array<{
		dateKey: string;
		dayNumber: number;
		inCurrentMonth: boolean;
	}> = [];
	for (let i = 0; i < 42; i++) {
		const key = addDaysToDateKey(gridStart, i);
		days.push({
			dateKey: key,
			dayNumber: Number(key.slice(8, 10)),
			inCurrentMonth: key.startsWith(targetMonth),
		});
	}
	// Se a última linha inteira pertencer ao mês seguinte, enxuga para 35 células
	if (days.slice(35).every((item) => !item.inCurrentMonth)) {
		return days.slice(0, 35);
	}
	return days;
}

function formatCalendarPeriodLabel(
	anchorDateKey: string,
	view: "week" | "month" | "list",
): string {
	const anchorDate = parseDateKeyToUtcNoon(anchorDateKey);
	if (view === "month") {
		const raw = new Intl.DateTimeFormat("pt-BR", {
			timeZone: "UTC",
			month: "long",
			year: "numeric",
		}).format(anchorDate);
		return raw.charAt(0).toUpperCase() + raw.slice(1);
	}
	if (view === "week") {
		const startKey = startOfWeekMondayKey(anchorDateKey);
		const endKey = addDaysToDateKey(startKey, 6);
		const fmt = new Intl.DateTimeFormat("pt-BR", {
			timeZone: "UTC",
			day: "2-digit",
			month: "short",
		});
		return `${fmt.format(parseDateKeyToUtcNoon(startKey))} – ${fmt.format(parseDateKeyToUtcNoon(endKey))}`;
	}
	return "Todas as publicações e agendamentos";
}

function formatDayLongLabel(dateKey: string): string {
	if (!dateKey) return "";
	const raw = new Intl.DateTimeFormat("pt-BR", {
		timeZone: "UTC",
		weekday: "long",
		day: "2-digit",
		month: "long",
	}).format(parseDateKeyToUtcNoon(dateKey));
	return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function buildScheduleForClickedDay({
	dateKey,
	todayKey,
	timeZone,
	postingSlots,
}: {
	dateKey: string;
	todayKey: string;
	timeZone: string;
	postingSlots: string[];
}): string | null {
	if (dateKey < todayKey) return null;
	const cleanSlots = postingSlots.filter((s) =>
		/^([01]\d|2[0-3]):([0-5]\d)$/.test(s.trim()),
	);
	const candidateSlots =
		cleanSlots.length > 0 ? cleanSlots : ["10:00", "14:00", "19:00", "21:00"];

	const nowMs = Date.now();
	for (const slot of candidateSlots) {
		const localStr = `${dateKey}T${slot.trim()}`;
		const iso = zonedLocalToUtcIso(localStr, timeZone);
		if (iso && new Date(iso).getTime() > nowMs + 3 * 60_000) {
			return localStr;
		}
	}

	if (dateKey === todayKey) {
		const fallback = `${dateKey}T23:45`;
		const iso = zonedLocalToUtcIso(fallback, timeZone);
		if (iso && new Date(iso).getTime() > nowMs + 3 * 60_000) {
			return fallback;
		}
		return null;
	}

	return `${dateKey}T${candidateSlots[0] || "10:00"}`;
}

/* ─── Visão Geral (OverviewPage) ───────────────────────────────────────────── */

export function OverviewPage() {
	const { data, accountId } = useWorkspace();
	const account = data?.accounts.find((a) => a.id === accountId);
	const socialSnapshot = readWorkspaceSocialSnapshot(data);
	const socialConnectedCount = socialSnapshot.accounts.length;

	const scheduledTotal =
		(data?.publications.filter((p) => p.status === "scheduled").length ?? 0) +
		(data?.socialPublications?.filter((p) => p.status === "scheduled").length ??
			0);
	const publishedTotal =
		(data?.publications.filter((p) => p.status === "published").length ?? 0) +
		(data?.socialPublications?.filter((p) => p.status === "published").length ??
			0);

	const unifiedDistributionItems = useMemo(() => {
		const orgTz = resolveSafeTimeZone(data?.settings.timeZone);
		const items: Array<{
			key: string;
			title: string;
			badges: Array<{ platform: string; shortLabel: string }>;
			statusText: string;
			whenIso: string;
			timeZone: string;
		}> = [];

		for (const pub of data?.socialPublications ?? []) {
			const assetName =
				data?.assets.find((a) => a.id === pub.assetId)?.name ||
				"Conteúdo multi-redes";
			const uniquePlatforms = Array.from(
				new Set(pub.targets.map((t) => t.platform)),
			);
			items.push({
				key: `social-${pub.id}`,
				title: assetName,
				badges: uniquePlatforms.map((plat) => ({
					platform: plat,
					shortLabel: getUniversalPlatformMeta(plat).shortLabel,
				})),
				statusText: socialStatusDisplay(pub.status).label,
				whenIso: pub.scheduledFor || pub.createdAt,
				timeZone: pub.timezone || orgTz,
			});
		}

		for (const pub of data?.publications ?? []) {
			const igUser = data?.accounts.find((a) => a.id === pub.accountId)?.username;
			const assetName = data?.assets.find((a) => a.id === pub.assetId)?.name;
			items.push({
				key: `meta-${pub.id}`,
				title: igUser
					? `@${igUser.replace(/^@+/, "")}`
					: assetName || "Instagram",
				badges: [{ platform: "instagram", shortLabel: "IG" }],
				statusText: statusLabel[pub.status] || pub.status,
				whenIso: pub.publishAt,
				timeZone: orgTz,
			});
		}

		items.sort((a, b) => b.whenIso.localeCompare(a.whenIso));
		return items;
	}, [
		data?.socialPublications,
		data?.publications,
		data?.assets,
		data?.accounts,
		data?.settings.timeZone,
	]);

	return (
		<OperationsShell>
			<section className="ops-hero">
				<div className="ops-hero-copy">
					<span className="ops-badge">
						<span className="ops-dot" />
						{socialConnectedCount > 0
							? `${socialConnectedCount} ${socialConnectedCount === 1 ? "REDE SOCIAL CONECTADA" : "REDES SOCIAIS CONECTADAS"}`
							: account?.status === "connected"
								? "INSTAGRAM CONECTADO À API OFICIAL"
								: "SEU CONTEÚDO, DO BRUTO À PUBLICAÇÃO"}
					</span>
					<h2>
						Você grava.
						<br />O agente entra em cena.
					</h2>
					<p>
						Um só espaço para criar, editar e publicar. Seu editor de sempre,
						com uma nova operação de conteúdo ao redor.
					</p>
					<div className="ops-row wrap">
						<ContentIntakeButton label="Enviar vídeos" />
						<Link href="/projects" className="ops-button">
							Abrir editor <ArrowUpRight size={15} />
						</Link>
					</div>
				</div>
				<div className="ops-orbit" aria-hidden="true">
					<div className="ops-orbit-ring" />
					<div className="ops-orbit-core">
						<Sparkles size={32} />
					</div>
					{[
						["01", "Seus vídeos"],
						["02", "Agente edita"],
						["03", "Sua revisão"],
						["04", "Redes sociais"],
					].map(([n, title]) => (
						<div key={n} className="ops-orbit-label">
							<small>{n}</small>
							{title}
						</div>
					))}
				</div>
			</section>
			<div className="ops-grid four" style={{ marginBottom: 30 }}>
				<Metric
					label="Vídeos enviados ao Estúdio"
					value={data?.assets.filter((a) => a.kind === "source").length}
					note="disponíveis para edição"
				/>
				<Metric
					label="Projetos no editor"
					value={data?.editorProjectCount}
					note="salvos neste servidor"
				/>
				<Metric
					label="Agendados"
					value={scheduledTotal}
					note="todas as redes conectadas"
				/>
				<Metric
					label="Publicados"
					value={publishedTotal}
					note="confirmados nas redes"
				/>
			</div>
			<div className="ops-row between" style={{ marginBottom: 16 }}>
				<div>
					<div className="ops-overline">AGORA</div>
					<h2 className="ops-section-title">Esteira de produção</h2>
				</div>
				<Link href="/conteudos" className="ops-badge">
					Ver conteúdos →
				</Link>
			</div>
			<div className="ops-grid four">
				{[
					["queued", "Entrada"],
					["editing", "Edição"],
					["review", "Prontos"],
					["distribution", "Distribuição"],
				].map(([state, title]) => (
					<section key={state} className="ops-card">
						<div className="ops-row between">
							<h3>{title}</h3>
							<span className="ops-muted">
								{state === "distribution"
									? (data?.publications.filter(
											(p) => !["failed", "cancelled"].includes(p.status),
										).length || 0) +
										(data?.socialPublications?.filter(
											(p) => p.status !== "failed",
										).length || 0)
									: data?.tasks.filter((t) => t.status === state).length || 0}
							</span>
						</div>
						<div className="ops-list" style={{ marginTop: 18 }}>
							{state === "distribution"
								? unifiedDistributionItems.slice(0, 4).map((item) => (
										<div className="ops-item" key={item.key}>
											<div
												className="ops-row between wrap"
												style={{ gap: 6 }}
											>
												<strong
													style={{
														overflow: "hidden",
														textOverflow: "ellipsis",
														whiteSpace: "nowrap",
														maxWidth: "100%",
													}}
													title={item.title}
												>
													{item.title}
												</strong>
												<div className="ops-row wrap" style={{ gap: 4 }}>
													{item.badges.map((b) => (
														<span
															key={`${item.key}-${b.platform}`}
															className="ops-social-badge"
															data-platform={b.platform}
														>
															{b.shortLabel}
														</span>
													))}
												</div>
											</div>
											<p>
												{item.statusText} ·{" "}
												{formatDate({
													value: item.whenIso,
													timeZone: item.timeZone,
												})}
											</p>
										</div>
									))
								: data?.tasks
										.filter((t) => t.status === state)
										.slice(-4)
										.map((t) => (
											<div className="ops-item ops-task compact" key={t.id}>
												<div className="ops-task-head">
													<TaskThumbnail assetId={t.exportAssetId ?? t.assetId} />
													<div className="ops-task-copy">
														<strong title={t.title}>{t.title}</strong>
														<TaskChips task={t} duration={null} compact />
														<span className="ops-task-meta">
															{[t.templateName, formatWhen(t.updatedAt)]
																.filter(Boolean)
																.join(" · ")}
														</span>
													</div>
												</div>
												{t.projectId && (
													<Link
														className="ops-badge"
														href={"/editor/" + t.projectId}
													>
														Abrir projeto
													</Link>
												)}
											</div>
										))}
							{(state === "distribution"
								? unifiedDistributionItems.length === 0
								: !data?.tasks.some((t) => t.status === state)) && (
								<p className="ops-muted" style={{ padding: "24px 0" }}>
									Nenhum conteúdo aqui.
								</p>
							)}
						</div>
					</section>
				))}
			</div>
		</OperationsShell>
	);
}

export function ProposalCard({ proposal }: { proposal: PublicationProposal }) {
	const { data, refresh } = useWorkspace();
	const [approved, setApproved] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	if (!data) return null;
	const requiresTunnel = proposal.items.some(
		(item) =>
			data.accounts.find((account) => account.id === item.accountId)
				?.loginType === "instagram",
	);
	return (
		<section className="ops-card" style={{ marginBottom: 16 }}>
			<h3>Conferir plano de publicação</h3>
			<div className="ops-list" style={{ marginTop: 12 }}>
				{proposal.items.map((item, i) => (
					<div className="ops-item" key={i}>
						<strong>
							@{data.accounts.find((a) => a.id === item.accountId)?.username} ·{" "}
							{formatDate({
								value: item.publishAt,
								timeZone: data.settings.timeZone,
							})}
						</strong>
						<p>{data.assets.find((a) => a.id === item.assetId)?.name}</p>
						<p data-i18n-skip="true">
							{item.caption || "Sem legenda de publicação"}
						</p>
						<a
							className="ops-badge"
							href={assetUrl(item.assetId)}
							target="_blank"
							rel="noreferrer"
						>
							Ver vídeo final
						</a>
						{proposal.preflight?.items[i] && (
							<div className="ops-muted" style={{ marginTop: 12 }}>
								<strong>Pré-voo aprovado</strong>
								<ul>
									{proposal.preflight.items[i].checks.map((check) => (
										<li key={check}>{check}</li>
									))}
								</ul>
							</div>
						)}
					</div>
				))}
			</div>
			<label className="ops-check">
				<input
					type="checkbox"
					checked={approved}
					onChange={(e) => setApproved(e.target.checked)}
				/>
				<span>
					Conferi vídeos, contas e horários.
					<small>
						Autorizo o envio do arquivo à Meta e a publicação no horário
						indicado. Fuso: {data.settings.timeZone}.
					</small>
				</span>
			</label>
			{error && (
				<div className="ops-alert" role="alert">
					{error}
				</div>
			)}
			<button
				className="ops-button primary"
				disabled={
					!approved || busy || (requiresTunnel && !data.settings.hasMediaHost)
				}
				onClick={() => {
					setBusy(true);
					setError("");
					void workspaceRequest({
						action: "confirm_publication",
						proposalId: proposal.id,
						confirmMediaTransfer: true,
					})
						.then(refresh)
						.catch((e) => setError(e.message))
						.finally(() => setBusy(false));
				}}
			>
				{busy ? "Validando novamente…" : "Confirmar agendamento"}
			</button>
			{requiresTunnel && !data.settings.hasMediaHost && (
				<p className="ops-muted">
					Esta conta usa Instagram Login e exige uma URL HTTPS pública para o
					vídeo. Configure o componente de publicação em Configurações.
				</p>
			)}
		</section>
	);
}

/* ─── Agenda Editorial + Calendário Visual (AgendaPage) ────────────────────── */

interface UnifiedEditorialItem {
	uid: string;
	kind: "social" | "meta";
	id: string;
	assetId: string;
	assetName: string;
	caption: string;
	whenIso: string;
	isScheduled: boolean;
	dateKey: string;
	timeLabel: string;
	statusLabel: string;
	statusBadgeClass: string;
	targets: Array<{
		key: string;
		platform: string;
		shortLabel: string;
		label: string;
		handle: string;
		statusLabel: string;
		permalink: string | null;
		error: string | null;
	}>;
	error: string | null;
	rawSocial?: PicsartSocialPublishRecord;
	rawMeta?: Publication;
}

export function AgendaPage() {
	const { data, accountId, refresh } = useWorkspace();
	const canOpenMarketing = readWorkspaceSocialSnapshot(data).canOpenMarketing;
	const searchParams = useSearchParams();
	const queryAssetId = searchParams.get("asset") || "";

	const composerSectionRef = useRef<HTMLElement | null>(null);
	const orgTimeZone = resolveSafeTimeZone(data?.settings.timeZone);
	const todayKey = useMemo(
		() => zonedDateKey(Date.now(), orgTimeZone),
		[orgTimeZone],
	);

	// Estado do Calendário Editorial Visual
	const [calendarView, setCalendarView] = useState<"week" | "month" | "list">(
		"week",
	);
	const [anchorDateKey, setAnchorDateKey] = useState(() =>
		zonedDateKey(Date.now(), orgTimeZone),
	);
	const [selectedDateKey, setSelectedDateKey] = useState(() =>
		zonedDateKey(Date.now(), orgTimeZone),
	);
	const [externalScheduleReq, setExternalScheduleReq] = useState<{
		when: string;
		nonce: number;
	} | null>(null);

	const [refreshingPubId, setRefreshingPubId] = useState<string | null>(null);
	const [deletingPubId, setDeletingPubId] = useState<string | null>(null);
	const [editorialError, setEditorialError] = useState("");

	// Estados do Modo Avançado: Meta Graph API com token manual
	const [assetId, setAssetId] = useState(queryAssetId);
	const [caption, setCaption] = useState("");
	const [when, setWhen] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	useEffect(() => {
		if (queryAssetId) {
			setAssetId(queryAssetId);
		}
	}, [queryAssetId]);

	const editorialItems = useMemo<UnifiedEditorialItem[]>(() => {
		const list: UnifiedEditorialItem[] = [];

		for (const pub of data?.socialPublications ?? []) {
			const assetName =
				data?.assets.find((a) => a.id === pub.assetId)?.name ||
				"Conteúdo multi-redes";
			const whenIso = pub.scheduledFor || pub.createdAt;
			const statusInfo = socialStatusDisplay(pub.status);

			list.push({
				uid: `social:${pub.id}`,
				kind: "social",
				id: pub.id,
				assetId: pub.assetId,
				assetName,
				caption: pub.caption || "",
				whenIso,
				isScheduled: pub.status === "scheduled",
				dateKey: zonedDateKey(whenIso, orgTimeZone),
				timeLabel: formatTimeOnly(whenIso, orgTimeZone),
				statusLabel: statusInfo.label,
				statusBadgeClass: statusInfo.badgeClass,
				targets: pub.targets.map((t, idx) => {
					const meta = getUniversalPlatformMeta(t.platform);
					const tStatus = socialStatusDisplay(t.status || pub.status);
					return {
						key: `${pub.id}-${t.platform}-${t.accountId}-${idx}`,
						platform: meta.platform,
						shortLabel: meta.shortLabel,
						label: meta.label,
						handle: formatSocialHandle(t.username) || meta.label,
						statusLabel: tStatus.label,
						permalink: t.permalink || null,
						error: t.error || null,
					};
				}),
				error: pub.error || null,
				rawSocial: pub,
			});
		}

		for (const pub of data?.publications ?? []) {
			const assetName =
				data?.assets.find((a) => a.id === pub.assetId)?.name ||
				"Vídeo Meta Graph";
			const igAcc = data?.accounts.find((a) => a.id === pub.accountId);
			const handle = igAcc ? formatSocialHandle(igAcc.username) : "Instagram";
			const statusInfo = socialStatusDisplay(pub.status);

			list.push({
				uid: `meta:${pub.id}`,
				kind: "meta",
				id: pub.id,
				assetId: pub.assetId,
				assetName,
				caption: pub.caption || "",
				whenIso: pub.publishAt,
				isScheduled: pub.status === "scheduled",
				dateKey: zonedDateKey(pub.publishAt, orgTimeZone),
				timeLabel: formatTimeOnly(pub.publishAt, orgTimeZone),
				statusLabel: statusLabel[pub.status] || statusInfo.label,
				statusBadgeClass: pub.status,
				targets: [
					{
						key: `meta-target-${pub.id}`,
						platform: "instagram",
						shortLabel: "IG",
						label: "Instagram (Meta Graph)",
						handle: handle || "Instagram",
						statusLabel: statusLabel[pub.status] || statusInfo.label,
						permalink: pub.permalink || null,
						error: pub.error || null,
					},
				],
				error: pub.error || null,
				rawMeta: pub,
			});
		}

		list.sort((a, b) => a.whenIso.localeCompare(b.whenIso));
		return list;
	}, [
		data?.socialPublications,
		data?.publications,
		data?.assets,
		data?.accounts,
		orgTimeZone,
	]);

	const itemsByDate = useMemo(() => {
		const map = new Map<string, UnifiedEditorialItem[]>();
		for (const item of editorialItems) {
			if (!item.dateKey) continue;
			const bucket = map.get(item.dateKey);
			if (bucket) {
				bucket.push(item);
			} else {
				map.set(item.dateKey, [item]);
			}
		}
		return map;
	}, [editorialItems]);

	const gridDays = useMemo(() => {
		if (calendarView === "week") return buildWeekDays(anchorDateKey);
		if (calendarView === "month") return buildMonthGridDays(anchorDateKey);
		return [];
	}, [calendarView, anchorDateKey]);

	const selectedDayItems = useMemo(
		() => itemsByDate.get(selectedDateKey) ?? [],
		[itemsByDate, selectedDateKey],
	);

	const listOrderedItems = useMemo(
		() => [...editorialItems].sort((a, b) => b.whenIso.localeCompare(a.whenIso)),
		[editorialItems],
	);

	function navigatePeriod(direction: -1 | 1) {
		setAnchorDateKey((curr) =>
			calendarView === "month"
				? addMonthsToDateKey(curr, direction)
				: addDaysToDateKey(curr, direction * 7),
		);
	}

	function jumpToToday() {
		const nowKey = zonedDateKey(Date.now(), orgTimeZone);
		setAnchorDateKey(nowKey);
		setSelectedDateKey(nowKey);
	}

	function handleDayCellSelect(dateKey: string, triggerScheduleFill: boolean) {
		setSelectedDateKey(dateKey);
		if (!triggerScheduleFill) return;

		const candidate = buildScheduleForClickedDay({
			dateKey,
			todayKey,
			timeZone: orgTimeZone,
			postingSlots: data?.settings.postingSlots ?? [],
		});
		if (!candidate) return;

		setExternalScheduleReq({
			when: candidate,
			nonce: Date.now(),
		});
		composerSectionRef.current?.scrollIntoView({
			behavior: "smooth",
			block: "start",
		});
	}

	async function handleRefreshSocialPostStatus(publicationId: string) {
		setRefreshingPubId(publicationId);
		setEditorialError("");
		try {
			await workspaceAction("social_post_status", { publicationId });
			await refresh();
		} catch (err) {
			setEditorialError(
				err instanceof Error
					? err.message
					: "Não foi possível consultar o status atualizado da publicação.",
			);
		} finally {
			setRefreshingPubId(null);
		}
	}

	async function handleDeleteSocialRecord(publicationId: string) {
		setDeletingPubId(publicationId);
		setEditorialError("");
		try {
			await workspaceAction("social_delete_record", { publicationId });
			await refresh();
		} catch (err) {
			setEditorialError(
				err instanceof Error
					? err.message
					: "Não foi possível remover o registro do histórico.",
			);
		} finally {
			setDeletingPubId(null);
		}
	}

	async function planMetaManual() {
		setBusy(true);
		setError("");
		try {
			const publishAt = when
				? (zonedLocalToUtcIso(when, orgTimeZone) ??
					new Date(when).toISOString())
				: new Date(Date.now() + 180_000).toISOString();
			await workspaceRequest({
				action: "prepare_publication",
				items: [{ assetId, accountId, caption, publishAt }],
			});
			await refresh();
		} catch (e) {
			setError(e instanceof Error ? e.message : "Falha no plano.");
		} finally {
			setBusy(false);
		}
	}

	const pendingProposals =
		data?.proposals.filter(
			(proposal) =>
				proposal.status === "pending" &&
				proposal.items.some((item) => item.accountId === accountId),
		) || [];

	function renderEditorialItemCard(item: UnifiedEditorialItem) {
		const noMarketing = item.rawSocial && ["review", "draft", "unconfirmed"].includes(item.rawSocial.status);
		return (
			<div className="ops-item" key={item.uid}>
				<div className="ops-row between wrap" style={{ gap: 8 }}>
					<div className="ops-row wrap" style={{ gap: 8 }}>
						<strong>{item.assetName}</strong>
						<span className="ops-muted" style={{ fontSize: 12 }}>
							{formatDate({ value: item.whenIso, timeZone: orgTimeZone })}
						</span>
					</div>
					<span className={"ops-badge " + item.statusBadgeClass}>
						{item.statusLabel}
					</span>
				</div>

				<div className="ops-row wrap" style={{ gap: 6, marginTop: 8 }}>
					{item.targets.map((target) => (
						<span
							key={target.key}
							className="ops-badge"
							style={{ gap: 6, paddingLeft: 6 }}
						>
							<span
								className="ops-social-badge"
								data-platform={target.platform}
							>
								{target.shortLabel}
							</span>
							<span>
								{target.handle} · {target.statusLabel}
							</span>
						</span>
					))}
				</div>

				<p style={{ marginTop: 8, marginBottom: 0 }}>
					{item.caption || "Sem legenda"}
				</p>

				{item.error && (
					<div className="ops-alert" style={{ marginTop: 8, marginBottom: 0 }}>
						{item.error}
					</div>
				)}
				{item.targets
					.filter((t) => t.error && t.error !== item.error)
					.map((t) => (
						<div
							className="ops-alert"
							key={`err-${t.key}`}
							style={{ marginTop: 8, marginBottom: 0 }}
						>
							{t.label}: {t.error}
						</div>
					))}

				<div className="ops-row wrap" style={{ gap: 8, marginTop: 10 }}>
					{item.targets
						.filter((t) => Boolean(t.permalink))
						.map((t) => (
							<a
								key={`perm-${t.key}`}
								className="ops-button small"
								href={t.permalink || "#"}
								target="_blank"
								rel="noreferrer"
							>
								<ExternalLink size={12} /> Abrir post ({t.shortLabel}) ↗
							</a>
						))}

					{noMarketing && (
						canOpenMarketing ? (
							<a className="ops-button small" href="/app/marketing/postagens" target="_top">
								Conferir no Marketing
							</a>
						) : (
							<span>Peça a um gestor que confira a postagem no Marketing antes de repetir.</span>
						)
					)}
					{item.kind === "social" && !noMarketing && (
						<>
							<button
								type="button"
								className="ops-button small"
								disabled={refreshingPubId === item.id}
								onClick={() => void handleRefreshSocialPostStatus(item.id)}
							>
								<RefreshCw
									size={12}
									className={
										refreshingPubId === item.id ? "animate-spin" : undefined
									}
								/>
								{refreshingPubId === item.id
									? "Consultando…"
									: "Atualizar status"}
							</button>
							<button
								type="button"
								className="ops-button small danger"
								disabled={deletingPubId === item.id}
								onClick={() => void handleDeleteSocialRecord(item.id)}
							>
								<Trash2 size={12} />
								{deletingPubId === item.id ? "Removendo…" : "Remover"}
							</button>
						</>
					)}
				</div>
			</div>
		);
	}

	return (
		<OperationsShell>
			{/* 1. Compositor Universal Multi-Redes no Topo */}
			<section
				ref={composerSectionRef}
				className="ops-card"
				style={{ marginBottom: 22 }}
			>
				<div
					className="ops-row between wrap"
					style={{ marginBottom: 14, gap: 10 }}
				>
					<div>
						<div className="ops-overline">DISTRIBUIÇÃO SIMULTÂNEA</div>
						<h2 className="ops-row" style={{ marginTop: 4 }}>
							<Share2 size={20} /> Publicação Universal Multi-Redes
						</h2>
						<p className="ops-muted" style={{ margin: "4px 0 0" }}>
							Publique ou agende vídeos e imagens simultaneamente nas redes
							conectadas e em conversas do WhatsApp, com legendas adaptadas por
							IA.
						</p>
					</div>
					<div className="ops-row wrap" style={{ gap: 8 }}>
						<button
							type="button"
							className="ops-button small"
							onClick={openCrmSocialConnections}
						>
							<ExternalLink size={13} /> Conexões → Redes Sociais
						</button>
						<Link
							href="/configuracoes?tab=social"
							className="ops-button small"
						>
							<Plus size={13} /> Gerenciar redes
						</Link>
					</div>
				</div>

				<SocialPublishComposer
					initialAssetId={queryAssetId}
					externalScheduleRequest={externalScheduleReq}
					onPublished={(pub) => {
						const targetIso = pub.scheduledFor || pub.createdAt;
						const key = zonedDateKey(targetIso, orgTimeZone);
						if (key) {
							setAnchorDateKey(key);
							setSelectedDateKey(key);
						}
					}}
				/>
			</section>

			{/* 2. Calendário Editorial Visual (Semana · Mês · Lista) */}
			<section className="ops-card" style={{ marginBottom: 22 }}>
				<div className="ops-calendar-toolbar">
					<div>
						<div className="ops-overline">CALENDÁRIO EDITORIAL</div>
						<h2 className="ops-row" style={{ marginTop: 4 }}>
							<CalendarDays size={20} />{" "}
							{formatCalendarPeriodLabel(anchorDateKey, calendarView)}
						</h2>
					</div>

					<div className="ops-row wrap" style={{ gap: 10 }}>
						<span className="ops-badge">{orgTimeZone}</span>

						<div
							className="ops-calendar-view-switch"
							role="tablist"
							aria-label="Modo de visualização do calendário"
						>
							<button
								type="button"
								role="tab"
								aria-selected={calendarView === "week"}
								className={calendarView === "week" ? "active" : ""}
								onClick={() => setCalendarView("week")}
							>
								Semana
							</button>
							<button
								type="button"
								role="tab"
								aria-selected={calendarView === "month"}
								className={calendarView === "month" ? "active" : ""}
								onClick={() => setCalendarView("month")}
							>
								Mês
							</button>
							<button
								type="button"
								role="tab"
								aria-selected={calendarView === "list"}
								className={calendarView === "list" ? "active" : ""}
								onClick={() => setCalendarView("list")}
							>
								<List size={13} /> Lista ({editorialItems.length})
							</button>
						</div>

						{calendarView !== "list" && (
							<div className="ops-calendar-nav">
								<button
									type="button"
									className="ops-button small"
									aria-label="Período anterior"
									onClick={() => navigatePeriod(-1)}
								>
									<ChevronLeft size={14} />
								</button>
								<button
									type="button"
									className="ops-button small"
									onClick={jumpToToday}
								>
									Hoje
								</button>
								<button
									type="button"
									className="ops-button small"
									aria-label="Próximo período"
									onClick={() => navigatePeriod(1)}
								>
									<ChevronRight size={14} />
								</button>
							</div>
						)}
					</div>
				</div>

				{editorialError && (
					<div className="ops-alert" role="alert" style={{ marginTop: 12 }}>
						{editorialError}
					</div>
				)}

				{calendarView !== "list" ? (
					<>
						<p className="ops-muted" style={{ marginTop: 8, marginBottom: 12 }}>
							Clique em um dia futuro para preencher a data automaticamente no
							agendador acima, ou selecione um dia para inspecionar os links e
							status das publicações.
						</p>

						<div className="ops-calendar-weekdays">
							{WEEKDAY_HEADERS.map((weekday) => (
								<div key={weekday}>{weekday}</div>
							))}
						</div>

						<div className={`ops-calendar-grid ${calendarView}`}>
							{gridDays.map((cell) => {
								const dayEntries = itemsByDate.get(cell.dateKey) ?? [];
								const isToday = cell.dateKey === todayKey;
								const isSelected = cell.dateKey === selectedDateKey;
								const isFutureOrToday = cell.dateKey >= todayKey;
								const visibleEntries =
									calendarView === "week"
										? dayEntries.slice(0, 6)
										: dayEntries.slice(0, 3);
								const hiddenCount = dayEntries.length - visibleEntries.length;

								return (
									<div
										key={cell.dateKey}
										role="button"
										tabIndex={0}
										className={
											"ops-calendar-day" +
											(!cell.inCurrentMonth && calendarView === "month"
												? " outside"
												: "") +
											(isToday ? " today" : "") +
											(isSelected ? " selected" : "") +
											(isFutureOrToday ? " future" : "")
										}
										onClick={() =>
											handleDayCellSelect(
												cell.dateKey,
												isFutureOrToday && dayEntries.length === 0,
											)
										}
										onKeyDown={(e) => {
											if (e.key === "Enter" || e.key === " ") {
												e.preventDefault();
												handleDayCellSelect(
													cell.dateKey,
													isFutureOrToday && dayEntries.length === 0,
												);
											}
										}}
									>
										<div className="ops-calendar-day-head">
											<span className="ops-calendar-day-num">
												{cell.dayNumber}
												{isToday && <small>Hoje</small>}
											</span>
											{isFutureOrToday && (
												<button
													type="button"
													className="ops-calendar-add-slot"
													title="Agendar neste dia"
													onClick={(e) => {
														e.stopPropagation();
														handleDayCellSelect(cell.dateKey, true);
													}}
												>
													+ Agendar
												</button>
											)}
										</div>

										<div className="ops-calendar-entries">
											{visibleEntries.map((entry) => {
												const uniquePlats = Array.from(
													new Set(entry.targets.map((t) => t.platform)),
												);
												return (
													<div
														key={entry.uid}
														className={`ops-calendar-entry ${entry.statusBadgeClass}`}
														onClick={(e) => {
															e.stopPropagation();
															setSelectedDateKey(cell.dateKey);
														}}
													>
														<div className="ops-row between" style={{ gap: 4 }}>
															<strong className="ops-calendar-entry-time">
																{entry.timeLabel}
															</strong>
															<span className="ops-calendar-entry-chips">
																{uniquePlats.slice(0, 4).map((plat) => (
																	<span
																		key={`${entry.uid}-${plat}`}
																		className="ops-social-badge"
																		data-platform={plat}
																	>
																		{getUniversalPlatformMeta(plat).shortLabel}
																	</span>
																))}
															</span>
														</div>
														<span className="ops-calendar-entry-title">
															{entry.caption || entry.assetName}
														</span>
													</div>
												);
											})}
											{hiddenCount > 0 && (
												<small className="ops-calendar-more">
													+{hiddenCount} mais neste dia
												</small>
											)}
										</div>
									</div>
								);
							})}
						</div>

						{/* Detalhes do Dia Selecionado */}
						<div className="ops-calendar-day-detail">
							<div className="ops-row between wrap" style={{ gap: 8 }}>
								<div>
									<strong style={{ fontSize: 14 }}>
										{formatDayLongLabel(selectedDateKey)}
									</strong>
									<small
										className="ops-muted"
										style={{ display: "block", marginTop: 2 }}
									>
										{selectedDayItems.length === 0
											? "Nenhuma publicação registrada para este dia."
											: `${selectedDayItems.length} ${selectedDayItems.length === 1 ? "publicação" : "publicações"} neste dia`}
									</small>
								</div>
								{selectedDateKey >= todayKey && (
									<button
										type="button"
										className="ops-button small primary"
										onClick={() => handleDayCellSelect(selectedDateKey, true)}
									>
										<Plus size={13} /> Agendar em{" "}
										{selectedDateKey.split("-").reverse().slice(0, 2).join("/")}
									</button>
								)}
							</div>

							{selectedDayItems.length > 0 && (
								<div className="ops-list" style={{ marginTop: 12 }}>
									{selectedDayItems.map((entry) =>
										renderEditorialItemCard(entry),
									)}
								</div>
							)}
						</div>
					</>
				) : (
					<div style={{ marginTop: 16 }}>
						{listOrderedItems.length > 0 ? (
							<div className="ops-list">
								{listOrderedItems.map((entry) =>
									renderEditorialItemCard(entry),
								)}
							</div>
						) : (
							<p className="ops-muted" style={{ margin: 0 }}>
								Nenhuma publicação ou agendamento registrado ainda. Use o
								compositor acima para publicar agora ou agendar.
							</p>
						)}
					</div>
				)}
			</section>

			{/* 3. Modo Avançado: Meta Graph API com Token Manual (Discreto no Rodapé) */}
			<details
				className="ops-card ops-advanced-meta-details"
				open={pendingProposals.length > 0}
			>
				<summary className="ops-advanced-meta-summary">
					<span>Modo avançado: Meta Graph API com token manual</span>
					<small className="ops-muted">
						{pendingProposals.length > 0
							? `${pendingProposals.length} proposta(s) aguardando confirmação`
							: "Agendamento direto por contêiner Graph API"}
					</small>
				</summary>

				<div style={{ marginTop: 18, display: "grid", gap: 20 }}>
					<div className="ops-grid two">
						<section className="ops-card">
							<h3 className="ops-row">
								<CalendarDays size={19} /> Agendar via Meta Graph API manual
							</h3>
							<p>
								Selecione uma exportação final e confira o plano antes de
								confirmar. Destino: @
								{data?.accounts.find((a) => a.id === accountId)?.username ||
									"selecione uma conta"}
								.
							</p>
							<label className="ops-field">
								Vídeo final
								<select
									aria-label="Vídeo final"
									value={assetId}
									onChange={(e) => setAssetId(e.target.value)}
								>
									<option value="">Escolha uma exportação</option>
									{data?.assets
										.filter((a) => a.kind === "export")
										.map((a) => {
											const compatible =
												a.media?.reelProfile?.compatible === true;
											return (
												<option key={a.id} value={a.id} disabled={!compatible}>
													{a.name}
													{compatible ? "" : " — formato antigo; reexporte"}
												</option>
											);
										})}
								</select>
								<small>
									Apenas MP4s validados para Reels (AAC 48 kHz/128 kbps) podem
									ser agendados neste modo manual.
								</small>
							</label>
							<label className="ops-field">
								Quando publicar ({orgTimeZone})
								<input
									type="datetime-local"
									value={when}
									onChange={(e) => setWhen(e.target.value)}
								/>
								<small>
									Interpretado no fuso configurado da empresa ({orgTimeZone}).
									Vazio: publicar em 3 minutos após confirmar.
								</small>
							</label>
							{(data?.settings.postingSlots?.length ?? 0) > 0 && (
								<div className="ops-field" style={{ marginTop: -4 }}>
									<small style={{ opacity: 0.85 }}>Horários preferidos:</small>
									<div
										className="ops-row wrap"
										style={{ gap: 8, marginTop: 6 }}
									>
										{data?.settings.postingSlots.map((slot) => {
											const slotValue = nextSlotInTimeZone(slot, orgTimeZone);
											if (!slotValue) return null;
											return (
												<button
													key={slot}
													type="button"
													className={
														"ops-button small" +
														(when === slotValue ? " primary" : "")
													}
													onClick={() => setWhen(slotValue)}
												>
													{slot}
												</button>
											);
										})}
									</div>
								</div>
							)}
							<label className="ops-field">
								Legenda de publicação
								<textarea
									maxLength={2200}
									value={caption}
									onChange={(e) => setCaption(e.target.value)}
								/>
							</label>
							{error && (
								<div className="ops-alert" role="alert">
									{error}
								</div>
							)}
							<button
								className="ops-button primary"
								disabled={busy || !assetId || !accountId}
								onClick={() => void planMetaManual()}
							>
								{busy ? "Validando requisitos…" : "Revisar plano"}
							</button>
							<label className="ops-field" style={{ marginTop: 14 }}>
								Importar vídeo final MP4
								<input
									disabled={busy}
									type="file"
									accept="video/mp4"
									onChange={(e) => {
										const file = e.target.files?.[0];
										e.target.value = "";
										if (!file) return;
										setBusy(true);
										void uploadAsset({ file, kind: "export" })
											.then((asset) => {
												setAssetId(asset.id);
											})
											.catch((err) =>
												setError(
													err instanceof Error ? err.message : "Falha no upload.",
												),
											)
											.finally(() => setBusy(false));
									}}
								/>
							</label>
						</section>
						<div>
							{pendingProposals.map((proposal) => (
								<ProposalCard proposal={proposal} key={proposal.id} />
							))}
							{pendingProposals.length === 0 && (
								<EmptyPanel
									title="Uma revisão antes de ir ao ar"
									text="O Estúdio prepara o plano Meta Graph. Você confere o conteúdo, a conta e os horários antes de confirmar."
								/>
							)}
						</div>
					</div>

					<section className="ops-card">
						<div className="ops-row between">
							<h3>
								Contêineres Meta Graph · @
								{data?.accounts.find((a) => a.id === accountId)?.username ||
									"nenhuma conta"}
							</h3>
							<span className="ops-badge">{orgTimeZone}</span>
						</div>
						<div className="ops-list" style={{ marginTop: 14 }}>
							{data?.publications
								.filter((p) => p.accountId === accountId)
								.sort((a, b) => b.publishAt.localeCompare(a.publishAt))
								.map((p) => (
									<div className="ops-item" key={p.id}>
										<div className="ops-row between wrap">
											<strong>
												{data.assets.find((a) => a.id === p.assetId)?.name}
											</strong>
											<span className={"ops-badge " + p.status}>
												{statusLabel[p.status]}
											</span>
										</div>
										<p>
											{formatDate({
												value: p.publishAt,
												timeZone: orgTimeZone,
											})}{" "}
											· {p.caption}
										</p>
										{p.containerId && (
											<p className="ops-muted">
												Meta:{" "}
												{p.providerStatus || "status ainda não registrado"}
												{typeof p.statusChecks === "number"
													? ` · ${p.statusChecks} consulta${p.statusChecks === 1 ? "" : "s"}`
													: ""}
												<br />
												Contêiner: {p.containerId}
											</p>
										)}
										{p.error && <div className="ops-alert">{p.error}</div>}
										<div className="ops-row wrap" style={{ gap: 8 }}>
											{p.permalink && (
												<a
													className="ops-button small"
													target="_blank"
													rel="noreferrer"
													href={p.permalink}
												>
													<ExternalLink size={12} /> Abrir post ↗
												</a>
											)}
											{(p.status === "needs_review" ||
												p.status === "failed") && (
												<button
													type="button"
													className="ops-button small primary"
													disabled={busy}
													onClick={() => {
														setBusy(true);
														setError("");
														const publishAt = when
															? (zonedLocalToUtcIso(when, orgTimeZone) ??
																nextFullHourIso())
															: nextFullHourIso();
														void workspaceRequest({
															action: "reschedule_publication",
															itemId: p.id,
															publishAt,
														})
															.then(refresh)
															.catch((err) =>
																setError(
																	err instanceof Error
																		? err.message
																		: "Falha ao reagendar publicação.",
																),
															)
															.finally(() => setBusy(false));
													}}
												>
													{when
														? "Reagendar para o horário escolhido"
														: "Reagendar (+1h)"}
												</button>
											)}
											{p.status === "scheduled" && (
												<button
													type="button"
													className="ops-button small danger"
													disabled={busy}
													onClick={() =>
														void workspaceRequest({
															action: "cancel_publication",
															jobId: p.id,
														})
															.then(refresh)
															.catch((err) =>
																setError(
																	err instanceof Error
																		? err.message
																		: "Falha ao cancelar.",
																),
															)
													}
												>
													Cancelar agendamento
												</button>
											)}
										</div>
									</div>
								))}
						</div>
						{!data?.publications.some((p) => p.accountId === accountId) && (
							<p className="ops-muted" style={{ marginBottom: 0 }}>
								Nenhuma publicação desta conta na agenda Meta Graph manual.
							</p>
						)}
					</section>
				</div>
			</details>
		</OperationsShell>
	);
}

export function InsightsPage() {
	const { accountId } = useWorkspace();
	const [insights, setInsights] = useState<InstagramInsights | null>(null);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const requestId = useRef(0);
	const load = useCallback(
		async (force = false) => {
			const ticket = ++requestId.current;
			setInsights(null);
			setError("");
			if (!accountId) return;
			setBusy(true);
			try {
				const value = await workspaceRequest<InstagramInsights>({
					action: "insights",
					accountId,
					force,
				});
				if (ticket === requestId.current) setInsights(value);
			} catch (e) {
				if (ticket === requestId.current)
					setError(
						e instanceof Error ? e.message : "Falha ao buscar métricas.",
					);
			} finally {
				if (ticket === requestId.current) setBusy(false);
			}
		},
		[accountId],
	);
	useEffect(() => {
		const counter = requestId;
		const timer = setTimeout(() => void load(), 0);
		return () => {
			clearTimeout(timer);
			counter.current++;
		};
	}, [load]);
	return (
		<OperationsShell>
			<div className="ops-row between" style={{ marginBottom: 20 }}>
				<div>
					<h2 className="ops-section-title">Dados reais. Decisões melhores.</h2>
					<p className="ops-muted">
						API oficial · últimas 30 publicações ·{" "}
						{insights
							? "atualizado " + formatDate({ value: insights.fetchedAt })
							: "selecione uma conta conectada"}
					</p>
				</div>
				<button
					className="ops-button"
					disabled={busy || !accountId}
					onClick={() => void load(true)}
				>
					<RefreshCw size={15} />
					{busy ? "Consultando…" : "Atualizar"}
				</button>
			</div>
			{error && (
				<div className="ops-alert" role="alert">
					{error}
				</div>
			)}
			{!accountId ? (
				<EmptyPanel
					title="Conecte seu Instagram"
					text="Não mostramos números simulados. Adicione uma conta profissional para consultar seus dados."
				>
					<Link className="ops-button primary" href="/configuracoes">
						Configurar Instagram
					</Link>
				</EmptyPanel>
			) : (
				<>
					<div className="ops-grid four">
						<Metric
							label="Seguidores"
							value={insights?.profile.followers_count}
							note="na conta selecionada"
						/>
						<Metric
							label="Visualizações"
							value={insights?.totals.views}
							note="soma das publicações consultadas"
						/>
						<Metric
							label="Interações"
							value={insights?.totals.total_interactions}
							note="quando a Meta disponibiliza"
						/>
						<Metric
							label="Compartilhamentos"
							value={insights?.totals.shares}
							note="últimas publicações"
						/>
					</div>
					<section className="ops-card" style={{ marginTop: 22 }}>
						<h2>Desempenho por publicação</h2>
						<p>
							“—” significa dado indisponível, não zero. Alcance por publicação
							não equivale ao alcance único da conta.
						</p>
						<div className="ops-table-wrap">
							<table className="ops-table">
								<thead>
									<tr>
										<th>Publicação</th>
										<th>Visualizações</th>
										<th>Alcance</th>
										<th>Curtidas</th>
										<th>Comentários</th>
										<th>Salvos</th>
									</tr>
								</thead>
								<tbody>
									{insights?.media.map((m) => (
										<tr key={m.id}>
											<td>
												<a target="_blank" rel="noreferrer" href={m.permalink}>
													{m.caption?.slice(0, 70) || m.id}
												</a>
												{m.insightsError && (
													<small
														className="ops-muted"
														style={{ display: "block" }}
													>
														Métricas parcialmente indisponíveis
													</small>
												)}
											</td>
											<td>{m.insights.views ?? "—"}</td>
											<td>{m.insights.reach ?? "—"}</td>
											<td>{m.like_count ?? "—"}</td>
											<td>{m.comments_count ?? "—"}</td>
											<td>{m.insights.saved ?? "—"}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
						{insights?.media.length === 0 && (
							<p>Não há publicações disponíveis para esta conta.</p>
						)}
					</section>
				</>
			)}
		</OperationsShell>
	);
}
