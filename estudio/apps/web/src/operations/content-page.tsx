"use client";

import { ExportQualitySummary } from "./export-quality-summary";
import { useMemo, useState } from "react";
import Link from "next/link";
import {
	CalendarClock,
	CircleCheckBig,
	Clock3,
	Download,
	Film,
	FolderOpen,
	Image as ImageIcon,
	Play,
	Send,
	Share2,
	Sparkles,
	Trash2,
} from "lucide-react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@/components/ui/dialog";
import { ContentIntakeButton } from "./content-intake";
import {
	assetUrl,
	canSendToWhatsapp,
	requestWhatsappSend,
	statusLabel,
	useWorkspace,
	workspaceRequest,
} from "./client";
import { useAppearance } from "./appearance";
import { TaskChips, TaskReport, useAssetDuration } from "./task-card";
import {
	EmptyPanel,
	OperationsShell,
	socialStatusDisplay,
} from "./shell";
import {
	SocialPublishComposer,
	cleanMediaTitle,
	getUniversalPlatformMeta,
	isImageAsset,
	readWorkspaceSocialSnapshot,
} from "./social-publish-composer";
import type { ContentAsset, EditTask } from "./types";

type ContentFilter =
	| "all"
	| "incoming"
	| "editing"
	| "review"
	| "scheduled"
	| "published";

const filters: Array<{ id: ContentFilter; label: string }> = [
	{ id: "all", label: "Todos" },
	{ id: "incoming", label: "Entrada" },
	{ id: "editing", label: "Em edição" },
	{ id: "review", label: "Prontos para revisar" },
	{ id: "scheduled", label: "Agendados" },
	{ id: "published", label: "Publicados" },
];

function date(value?: string | null) {
	if (!value) return "Agora";
	return new Intl.DateTimeFormat("pt-BR", {
		dateStyle: "short",
		timeStyle: "short",
	}).format(new Date(value));
}

function taskMatches({
	task,
	filter,
}: {
	task: EditTask;
	filter: ContentFilter;
}) {
	if (filter === "all") return true;
	if (filter === "incoming") return task.status === "queued";
	if (filter === "editing") return task.status === "editing";
	return filter === "review" && task.status === "review";
}

function buildQuickPublishButtonLabel(shortLabels: string[], totalCount: number) {
	if (totalCount === 0) return "Publicar";
	if (shortLabels.length <= 3) return `Publicar (${shortLabels.join(" · ")})`;
	return `Publicar (${totalCount} redes)`;
}

function QuickSocialPublishDialog({
	open,
	onOpenChange,
	asset,
	taskTitle,
}: {
	open: boolean;
	onOpenChange: (next: boolean) => void;
	asset: ContentAsset;
	taskTitle: string;
}) {
	const isImg = isImageAsset(asset);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				className="operations ops-intake-modal"
				style={{ maxWidth: 680 }}
			>
				<div className="ops-intake-body">
					<div>
						<div className="ops-overline">PUBLICAÇÃO RÁPIDA MULTI-REDES</div>
						<DialogTitle style={{ marginTop: 4 }}>{taskTitle}</DialogTitle>
						<DialogDescription style={{ marginTop: 4 }}>
							{isImg ? "Imagem pronta" : "Arquivo final"}: {asset.name}
						</DialogDescription>
					</div>

					{open && (
						<SocialPublishComposer
							key={asset.id}
							lockedAsset={asset}
							initialTitle={taskTitle}
							compact
							onCancel={() => onOpenChange(false)}
						/>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}

function ContentTaskCard({ task }: { task: EditTask }) {
	const { data, refresh } = useWorkspace();
	const [deleting, setDeleting] = useState(false);
	const [quickPublishOpen, setQuickPublishOpen] = useState(false);

	const source = data?.assets.find((asset) => asset.id === task.assetId);
	const exportAsset = data?.assets.find(
		(asset) => asset.id === task.exportAssetId,
	);
	const publishableAsset =
		exportAsset ?? (source && isImageAsset(source) ? source : undefined);

	const targetAssetId = publishableAsset?.id ?? task.exportAssetId;
	const matchingPublications = (data?.publications || []).filter(
		(item) => Boolean(targetAssetId) && item.assetId === targetAssetId,
	);
	const matchingSocialPublications = (data?.socialPublications || []).filter(
		(item) => Boolean(targetAssetId) && item.assetId === targetAssetId,
	);
	const publishedItem = matchingPublications.find(
		(item) => item.status === "published",
	);
	const publishedSocialItem = matchingSocialPublications.find(
		(item) => item.status === "published",
	);
	const isPublishedAnywhere = Boolean(publishedItem || publishedSocialItem);
	const publication = publishedItem ?? matchingPublications[0];
	const socialPublication = publishedSocialItem ?? matchingSocialPublications[0];
	const badgeStatus = isPublishedAnywhere ? "published" : task.status;
	const preview = exportAsset ?? source;
	const previewIsImage = isImageAsset(preview);
	const [duration, setDuration] = useAssetDuration(
		preview && !previewIsImage ? preview.id : undefined,
	);

	const socialSnapshot = readWorkspaceSocialSnapshot(data);
	const connectedSocialAccounts = socialSnapshot.accounts;
	const postableAccounts = connectedSocialAccounts.filter((a) => a.canPost);
	const activeForLabel =
		postableAccounts.length > 0 ? postableAccounts : connectedSocialAccounts;
	const uniqueShortLabels = Array.from(
		new Set(
			activeForLabel.map((a) => getUniversalPlatformMeta(a.platform).shortLabel),
		),
	);
	const quickPublishButtonLabel = buildQuickPublishButtonLabel(
		uniqueShortLabels,
		activeForLabel.length,
	);

	return (
		<article className="ops-content-card">
			<div className="ops-content-video">
				{preview ? (
					previewIsImage ? (
						<img src={assetUrl(preview.id)} alt={preview.name} />
					) : (
						<video
							preload="metadata"
							muted
							playsInline
							loop
							src={assetUrl(preview.id) + "#t=0.5"}
							onMouseEnter={({ currentTarget }) =>
								void currentTarget.play().catch(() => undefined)
							}
							onMouseLeave={({ currentTarget }) => currentTarget.pause()}
							onLoadedMetadata={({ currentTarget }) => {
								if (Number.isFinite(currentTarget.duration))
									setDuration(currentTarget.duration);
							}}
						/>
					)
				) : (
					<Film size={28} />
				)}
				<span className={"ops-badge " + badgeStatus}>
					{statusLabel[badgeStatus]}
				</span>
			</div>
			<div className="ops-content-card-copy">
				<div className="ops-row between">
					<h3>{task.title}</h3>
					<time>{date(task.updatedAt)}</time>
				</div>
				<p>
					{task.status === "queued"
						? task.engine === "hermes_picsart"
							? "Na fila da VPS para o Hermes + Picsart iniciar a edição."
							: `Na fila para ${task.providerChoice === "openai" ? "o OpenAI (Codex)" : "o Claude"} iniciar a edição.`
						: task.status === "editing"
							? task.engine === "hermes_picsart"
								? "Hermes + Picsart está montando a cena e renderizando no servidor."
								: `${task.providerChoice === "openai" ? "O OpenAI (Codex)" : "O Claude"} está analisando e montando a edição neste momento.`
							: isPublishedAnywhere
								? "Conteúdo publicado nas redes conectadas."
								: previewIsImage
									? "Imagem pronta para publicação multi-redes ou envio no WhatsApp."
									: task.templateName
										? `Editado com o template ${task.templateName}. Confira a prévia antes de publicar.`
										: "Edição pronta. Confira a prévia antes de publicar."}
				</p>
				<TaskChips task={task} duration={duration} />
				<div className="ops-content-checkpoints">
					<span className={task.status === "queued" ? "active" : "done"}>
						<Clock3 size={13} /> Envio
					</span>
					<span
						className={
							task.status === "editing"
								? "active"
								: task.status === "queued"
									? ""
									: "done"
						}
					>
						<Sparkles size={13} />{" "}
						{task.engine === "hermes_picsart"
							? "Hermes + Picsart"
							: task.providerChoice === "openai"
								? "OpenAI edita"
								: task.providerChoice === "claude"
									? "Claude edita"
									: "Agente edita"}
					</span>
					<span
						className={
							isPublishedAnywhere
								? "done"
								: task.status === "review"
									? "active"
									: ""
						}
					>
						<CircleCheckBig size={13} />{" "}
						{isPublishedAnywhere ? "Publicado" : "Sua revisão"}
					</span>
				</div>
				<TaskReport message={task.message} />
				<div className="ops-content-actions">
					{publishableAsset && (
						<button
							type="button"
							className="ops-button primary small"
							onClick={() => setQuickPublishOpen(true)}
						>
							<Share2 size={14} /> {quickPublishButtonLabel}
						</button>
					)}
					{task.projectId && (
						<Link
							className="ops-button small"
							href={"/editor/" + task.projectId}
						>
							<FolderOpen size={14} /> Abrir timeline
						</Link>
					)}
					{task.status === "queued" && (
						<Link
							className="ops-button primary small"
							href={"/fila?task=" + task.id}
						>
							<Sparkles size={14} /> Iniciar agora
						</Link>
					)}
					{task.status === "editing" && (
						<Link className="ops-button small" href={"/fila?task=" + task.id}>
							<Sparkles size={14} /> Acompanhar na fila
						</Link>
					)}
					{publishableAsset && (
						<a
							className="ops-button small"
							href={assetUrl(publishableAsset.id)}
							download={publishableAsset.name}
						>
							<Download size={14} /> Baixar prévia
						</a>
					)}
					{publishableAsset && canSendToWhatsapp() && (
						<button
							type="button"
							className="ops-button small"
							onClick={() =>
								requestWhatsappSend({
									assetId: publishableAsset.id,
									assetName: publishableAsset.name,
								})
							}
						>
							<Send size={14} /> Enviar no WhatsApp
						</button>
					)}
					{publishableAsset && !publication && !socialPublication && (
						<Link
							className="ops-button small"
							href={"/agenda?asset=" + encodeURIComponent(publishableAsset.id)}
						>
							<CalendarClock size={14} /> Abrir na Agenda
						</Link>
					)}
					{(publication || socialPublication) && (
						<Link className="ops-button small" href="/agenda">
							<Play size={14} />{" "}
							{socialPublication
								? socialStatusDisplay(socialPublication.status).label
								: publication
									? statusLabel[publication.status]
									: "Ver publicação"}
						</Link>
					)}
					{task.status !== "editing" && (
						<button
							type="button"
							className="ops-button small danger"
							disabled={deleting}
							onClick={() => {
								setDeleting(true);
								void workspaceRequest({
									action: "delete_task",
									taskId: task.id,
								})
									.then(refresh)
									.catch(() => undefined)
									.finally(() => setDeleting(false));
							}}
						>
							<Trash2 size={14} /> {deleting ? "Excluindo…" : "Excluir"}
						</button>
					)}
				</div>
			</div>

			{publishableAsset && (
				<QuickSocialPublishDialog
					open={quickPublishOpen}
					onOpenChange={setQuickPublishOpen}
					asset={publishableAsset}
					taskTitle={task.title}
				/>
			)}
		</article>
	);
}

function StandaloneAssetCard({ asset }: { asset: ContentAsset }) {
	const { data } = useWorkspace();
	const [quickPublishOpen, setQuickPublishOpen] = useState(false);
	const isImg = isImageAsset(asset);
	const title = cleanMediaTitle(asset.name);

	const matchingSocial = (data?.socialPublications || []).filter(
		(item) => item.assetId === asset.id,
	);
	const isPublished = matchingSocial.some((item) => item.status === "published");

	const socialSnapshot = readWorkspaceSocialSnapshot(data);
	const postableAccounts = socialSnapshot.accounts.filter((a) => a.canPost);
	const uniqueShortLabels = Array.from(
		new Set(
			postableAccounts.map((a) => getUniversalPlatformMeta(a.platform).shortLabel),
		),
	);
	const quickPublishButtonLabel = buildQuickPublishButtonLabel(
		uniqueShortLabels,
		postableAccounts.length,
	);

	return (
		<article className="ops-content-card">
			<div className="ops-content-video">
				{isImg ? (
					<img src={assetUrl(asset.id)} alt={asset.name} />
				) : (
					<video
						preload="metadata"
						muted
						playsInline
						loop
						src={assetUrl(asset.id) + "#t=0.5"}
						onMouseEnter={({ currentTarget }) =>
							void currentTarget.play().catch(() => undefined)
						}
						onMouseLeave={({ currentTarget }) => currentTarget.pause()}
					/>
				)}
				<span className={"ops-badge " + (isPublished ? "published" : "review")}>
					{isPublished ? "Publicado" : isImg ? "Imagem pronta" : "Pronto"}
				</span>
			</div>
			<div className="ops-content-card-copy">
				<div className="ops-row between">
					<h3>{title}</h3>
					<time>{date(asset.createdAt)}</time>
				</div>
				<p>
					{isImg
						? "Imagem do acervo pronta para publicar ou agendar nas redes conectadas e WhatsApp."
						: "Exportação pronta no acervo para publicação multi-redes."}
				</p>
				<div className="ops-row wrap" style={{ gap: 6 }}>
					<span className="ops-badge">
						{isImg ? (
							<>
								<ImageIcon size={12} /> Imagem
							</>
						) : (
							<>
								<Film size={12} /> Vídeo pronto
							</>
						)}
					</span>
				</div>
				<ExportQualitySummary report={asset.qualityReport} />
				<div className="ops-content-actions" style={{ marginTop: "auto" }}>
					<button
						type="button"
						className="ops-button primary small"
						onClick={() => setQuickPublishOpen(true)}
					>
						<Share2 size={14} /> {quickPublishButtonLabel}
					</button>
					<a
						className="ops-button small"
						href={assetUrl(asset.id)}
						download={asset.name}
					>
						<Download size={14} /> Baixar
					</a>
					{canSendToWhatsapp() && (
						<button
							type="button"
							className="ops-button small"
							onClick={() =>
								requestWhatsappSend({
									assetId: asset.id,
									assetName: asset.name,
								})
							}
						>
							<Send size={14} /> Enviar no WhatsApp
						</button>
					)}
					<Link
						className="ops-button small"
						href={"/agenda?asset=" + encodeURIComponent(asset.id)}
					>
						<CalendarClock size={14} /> Abrir na Agenda
					</Link>
				</div>
			</div>

			<QuickSocialPublishDialog
				open={quickPublishOpen}
				onOpenChange={setQuickPublishOpen}
				asset={asset}
				taskTitle={title}
			/>
		</article>
	);
}

export function ContentPage() {
	const { data } = useWorkspace();
	const appearance = useAppearance();
	const [filter, setFilter] = useState<ContentFilter>("all");
	const tasks = useMemo(
		() =>
			(data?.tasks || [])
				.filter((task) => taskMatches({ task, filter }))
				.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
		[data?.tasks, filter],
	);

	// Ativos de imagem ou exportações avulsas sem EditTask associada
	const standalonePublishableAssets = useMemo(() => {
		if (filter !== "all" && filter !== "review") return [];
		const referencedIds = new Set<string>();
		for (const t of data?.tasks || []) {
			if (t.assetId) referencedIds.add(t.assetId);
			if (t.exportAssetId) referencedIds.add(t.exportAssetId);
			for (const id of t.sourceAssetIds || []) {
				referencedIds.add(id);
			}
		}
		return (data?.assets || [])
			.filter(
				(asset) =>
					!referencedIds.has(asset.id) &&
					asset.kind !== "brand" &&
					(isImageAsset(asset) || asset.kind === "export"),
			)
			.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	}, [data?.assets, data?.tasks, filter]);

	const filteredMetaPubs = useMemo(
		() =>
			(data?.publications || []).filter((publication) =>
				filter === "scheduled"
					? publication.status === "scheduled"
					: filter === "published" && publication.status === "published",
			),
		[data?.publications, filter],
	);

	const filteredSocialPubs = useMemo(
		() =>
			(data?.socialPublications || []).filter((publication) =>
				filter === "scheduled"
					? publication.status === "scheduled"
					: filter === "published" && publication.status === "published",
			),
		[data?.socialPublications, filter],
	);

	const publicationCount = filteredMetaPubs.length + filteredSocialPubs.length;
	const showTasks = !["scheduled", "published"].includes(filter);
	const studioName = appearance.productName || "Estúdio de Conteúdo";
	const hasAnyContentCard =
		tasks.length > 0 || standalonePublishableAssets.length > 0;

	return (
		<OperationsShell>
			<section className="ops-content-heading">
				<div>
					<div className="ops-overline">CONTEÚDOS</div>
					<h2>{studioName} entra, suas redes saem prontas.</h2>
					<p>
						Envie o bruto, escolha como o agente deve editar e publique nas
						redes conectadas em poucos cliques.
					</p>
				</div>
				<ContentIntakeButton label="Novo conteúdo" />
			</section>
			<section className="ops-content-steps" aria-label="Fluxo do conteúdo">
				<div>
					<span>01</span>
					<strong>Upload direto</strong>
					<small>Bruto ou editado</small>
				</div>
				<div>
					<span>02</span>
					<strong>Agente edita</strong>
					<small>Transcrição, cortes e estilo</small>
				</div>
				<div>
					<span>03</span>
					<strong>Sua aprovação</strong>
					<small>Você revisa a prévia</small>
				</div>
				<div>
					<span>04</span>
					<strong>Publicação</strong>
					<small>Multi-redes ou agendamento</small>
				</div>
			</section>
			<div
				className="ops-tabs ops-content-tabs"
				role="tablist"
				aria-label="Filtrar conteúdos"
			>
				{filters.map((item) => (
					<button
						key={item.id}
						className={filter === item.id ? "active" : ""}
						onClick={() => setFilter(item.id)}
						role="tab"
						aria-selected={filter === item.id}
					>
						{item.label}
					</button>
				))}
			</div>
			{showTasks ? (
				hasAnyContentCard ? (
					<div className="ops-content-grid">
						{tasks.map((task) => (
							<ContentTaskCard key={task.id} task={task} />
						))}
						{standalonePublishableAssets.map((asset) => (
							<StandaloneAssetCard key={asset.id} asset={asset} />
						))}
					</div>
				) : (
					<EmptyPanel
						title="Nenhum conteúdo nesta etapa"
						text="Envie um vídeo e o agente cria uma edição revisável, sem publicar nada automaticamente."
					>
						<ContentIntakeButton label="Adicionar vídeos" />
					</EmptyPanel>
				)
			) : publicationCount ? (
				<section className="ops-card">
					<h3>
						{filter === "scheduled"
							? "Conteúdos agendados"
							: "Conteúdos publicados"}
					</h3>
					<div className="ops-list" style={{ marginTop: 16 }}>
						{filteredSocialPubs.map((pub) => (
							<div className="ops-item" key={pub.id}>
								<div className="ops-row between wrap" style={{ gap: 8 }}>
									<strong>
										{data?.assets.find((asset) => asset.id === pub.assetId)
											?.name || "Conteúdo publicado"}
									</strong>
									<div className="ops-row wrap" style={{ gap: 6 }}>
										{pub.targets.map((t) => {
											const meta = getUniversalPlatformMeta(t.platform);
											return (
												<span
													key={`${pub.id}-${t.accountId}-${t.platform}`}
													className="ops-social-badge"
													data-platform={t.platform}
												>
													{meta.shortLabel}
												</span>
											);
										})}
									</div>
								</div>
								<p>
									{date(pub.scheduledFor || pub.createdAt)} ·{" "}
									{pub.caption || "Sem legenda"}
								</p>
								<Link className="ops-button small" href="/agenda">
									Ver na Agenda
								</Link>
							</div>
						))}
						{filteredMetaPubs.map((publication) => (
							<div className="ops-item" key={publication.id}>
								<div className="ops-row between wrap" style={{ gap: 8 }}>
									<strong>
										{
											data?.assets.find(
												(asset) => asset.id === publication.assetId,
											)?.name
										}
									</strong>
									<span
										className="ops-social-badge"
										data-platform="instagram"
									>
										IG
									</span>
								</div>
								<p>
									{date(publication.publishAt)} ·{" "}
									{publication.caption || "Sem legenda"}
								</p>
								<Link className="ops-button small" href="/agenda">
									Ver publicação
								</Link>
							</div>
						))}
					</div>
				</section>
			) : (
				<EmptyPanel
					title={filter === "scheduled" ? "Nada agendado" : "Nada publicado"}
					text="Depois de revisar um vídeo ou imagem, você escolhe se quer exportar, publicar agora ou agendar."
				/>
			)}
		</OperationsShell>
	);
}
