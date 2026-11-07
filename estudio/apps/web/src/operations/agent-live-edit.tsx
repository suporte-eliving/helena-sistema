"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
	CircleAlert,
	CircleCheck,
	Copy,
	LoaderCircle,
	Sparkles,
	X,
} from "lucide-react";
import { useEditor } from "@/editor/use-editor";
import type { EditorCore } from "@/core";
import type { TextElement } from "@/timeline";
import { AGENT_START_PHRASE } from "@/integrations/agent-panel";
import { useIntegrationStore } from "@/integrations/client";
import {
	closeEditRequest,
	openEditRequest,
	restoreEditRequest,
	startBackgroundInterval,
	waitForAgent,
} from "@/integrations/edit-request";
import { clearOperations, useOperationStore } from "@/integrations/operations";
import { crmAiPost, workspaceRequest } from "./client";
import {
	createEditorHeartbeatGuard,
	EDITING_HEARTBEAT_MS,
	editorDispatchEnabled,
} from "./editor-liveness.mjs";
import type { EditTask, WorkspaceSnapshot } from "./types";

type LiveState = {
	kind: "waiting" | "working" | "review" | "error";
	/** Latest tool the agent ran, shown under the status while it edits. */
	detail?: string;
	message: string;
};

/** URL parameter that ties an Editor tab to the queued edit it is serving. */
export const EDIT_TASK_PARAM = "editTask";
/** How long the agent may stay silent mid-edit before the task is given up. */
export const AGENT_IDLE_LIMIT_MS = 3 * 60_000;

function requestedCaptionStyle(prompt: string) {
	const match = prompt.match(
		/\[AI_EDITA_CAPTION_STYLE:(clean|boxed|pulse|spotlight)\]/,
	);
	return match?.[1] || "";
}

export function verifyRequestedCaptions({
	editor,
	prompt,
}: {
	editor: EditorCore;
	prompt: string;
}) {
	if (/\[AI_EDITA_NO_VOICE:(music_sync|sound_bed)\]/.test(prompt)) return;
	const tracks = editor.scenes.getActiveScene().tracks;
	const assetsById = new Map(
		editor.media.getAssets().map((asset) => [asset.id, asset]),
	);
	const mainVideoElements = tracks.main.elements.filter(
		(element) => element.type === "video",
	);
	if (
		mainVideoElements.length > 0 &&
		mainVideoElements.every(
			(element) => assetsById.get(element.mediaId)?.hasAudio === false,
		)
	) {
		return;
	}
	const style = requestedCaptionStyle(prompt);
	if (!style) return;
	const captions: TextElement[] = [];
	for (const track of [tracks.main, ...tracks.overlay]) {
		for (const element of track.elements) {
			if (
				element.type === "text" &&
				element.name.startsWith("AI Edita · " + style + " · ")
			)
				captions.push(element);
		}
	}
	const hasBackgroundAudio = tracks.audio.some(
		(track) => track.elements.length > 0,
	);
	const hasAppliedMainEdits =
		mainVideoElements.length > 1 ||
		tracks.overlay.some((track) => track.elements.length > 0) ||
		mainVideoElements.some(
			(el) =>
				el.trimStart > 0 ||
				el.trimEnd > 0 ||
				(el.sourceDuration !== undefined && el.duration < el.sourceDuration) ||
				(el.effects?.length ?? 0) > 0 ||
				Object.keys(el.animations ?? {}).length > 0 ||
				(el.retime?.rate ?? 1) !== 1,
		);
	const hasUnmutedMainVideoAudio =
		!tracks.main.muted &&
		hasAppliedMainEdits &&
		mainVideoElements.some((el) => {
			const isElementMuted =
				el.isSourceAudioEnabled === false ||
				el.params?.muted === true ||
				(el as { muted?: boolean }).muted === true;
			return !isElementMuted && assetsById.get(el.mediaId)?.hasAudio !== false;
		});
	if (
		!captions.length &&
		prompt.includes("[AI_EDITA_NO_VOICE:auto]") &&
		(hasBackgroundAudio || hasUnmutedMainVideoAudio)
	) {
		return;
	}
	if (!captions.length)
		throw new Error(
			"A edição terminou sem as legendas no estilo escolhido. A tarefa foi mantida para revisão, sem marcar uma edição incompleta como pronta.",
		);
	if (
		["pulse", "spotlight"].includes(style) &&
		!captions.some(
			(element) => Object.keys(element.animations ?? {}).length > 0,
		)
	)
		throw new Error(
			"As legendas foram criadas, mas sem a animação obrigatória do estilo escolhido. Revise a tarefa antes de exportar.",
		);
	if (
		style === "spotlight" &&
		!captions.every(
			(element) => element.params["caption.style"] === "spotlight",
		)
	)
		throw new Error(
			"O visual spotlight foi criado sem o destaque progressivo por palavra. Revise a tarefa antes de exportar.",
		);
}

export function cancelActiveTimelineOperations(
	editor: Pick<EditorCore, "project">,
	currentTaskId?: string,
) {
	clearOperations();
	editor.project.cancelExport();
	if (currentTaskId) {
		closeEditRequest(currentTaskId);
	}
}

/** Keeps the queued task alive while the agent edits it on the visible timeline. */
export function AgentLiveEdit() {
	const searchParams = useSearchParams();
	const taskId = searchParams.get(EDIT_TASK_PARAM) || "";
	const editor = useEditor();
	const [state, setState] = useState<LiveState>({
		kind: "waiting",
		message: "Preparando o pedido para o agente…",
	});
	const [providerLabel, setProviderLabel] = useState("Claude");
	// The task id lives in the URL, so once the edit settles this banner has
	// nothing left to clear it and would stay over the editor forever.
	const [dismissed, setDismissed] = useState(false);
	const [copied, setCopied] = useState(false);
	const cancelCurrentRunRef = useRef<(() => void) | null>(null);

	useEffect(() => {
		if (!taskId) {
			cancelCurrentRunRef.current = null;
			return;
		}
		let stopped = false;
		let completed = false;
		let settled = false;
		let userCancelled = false;
		let cancelSent = false;
		let releaseSent = false;
		let lease = "";
		let stopHeartbeat: (() => void) | undefined;
		const abort = new AbortController();
		const activeProjectId = editor.project.getActiveOrNull()?.metadata.id;
		if (!activeProjectId) {
			cancelCurrentRunRef.current = null;
			return;
		}

		const cancelRemoteAgent = (opts?: { keepalive?: boolean }) => {
			if (cancelSent) return;
			cancelSent = true;
			void crmAiPost({ action: "cancel_editor_agent", taskId }, opts).catch(
				() => {},
			);
		};

		const releaseLeaseIfNeeded = () => {
			if (completed || settled || userCancelled || !lease || releaseSent) {
				return;
			}
			releaseSent = true;
			void workspaceRequest(
				{ action: "release_edit", input: { taskId, lease } },
				{ keepalive: true },
			).catch(() => {});
		};

		cancelCurrentRunRef.current = () => {
			userCancelled = true;
			stopped = true;
			abort.abort();
			stopHeartbeat?.();
			cancelActiveTimelineOperations(editor, taskId);
			cancelRemoteAgent({ keepalive: true });
			void workspaceRequest(
				{ action: "cancel_edit", taskId },
				{ keepalive: true },
			).catch(() => {});
			setState({
				kind: "error",
				message: "Edição cancelada pelo usuário.",
			});
		};

		async function monitor(projectId: string) {
			const update = (
				input: Record<string, unknown>,
				opts?: { keepalive?: boolean },
			) =>
				workspaceRequest(
					{
						action: "update_edit",
						input: { taskId, lease, projectId, ...input },
					},
					opts,
				);
			try {
				const task = await workspaceRequest<EditTask & { lease: string }>({
					action: "adopt_edit",
					input: { taskId, projectId },
				});
				lease = task.lease;
				if (stopped) {
					cancelRemoteAgent({ keepalive: true });
					releaseLeaseIfNeeded();
					return;
				}
				// The guided screen wrote the request before opening the Editor; after a
				// reload without it, the task itself still carries what was asked.
				if (!restoreEditRequest({ taskId, projectId }))
					openEditRequest({
						taskId,
						projectId,
						brief: task.prompt,
						autoRender: false,
					});
				const snap = await workspaceRequest<WorkspaceSnapshot>({
					action: "snapshot",
				});
				const activeProvider =
					task.providerChoice ?? snap.settings.localVpsProvider ?? "openai";
				const providerTitle = activeProvider === "openai" ? "OpenAI" : "Claude";
				if (!stopped) setProviderLabel(providerTitle);
				const liveMcpToken =
					useIntegrationStore.getState().connection?.mcpToken || "";
				const dispatchThisTask = editorDispatchEnabled(task, snap.settings);
				if (!dispatchThisTask) {
					await workspaceRequest({ action: "release_edit", input: { taskId, lease } });
					settled = true;
					closeEditRequest(taskId);
					setState({ kind: "waiting", message: "A edição automática está pausada. Na Fila, escolha Iniciar esta edição para executar somente este pedido." });
					return;
				}

				if (dispatchThisTask && liveMcpToken) {
					setState({
						kind: "working",
						message: `Iniciando edição ao vivo com ${providerTitle} na VPS…`,
					});
					await crmAiPost({
						action: "run_editor_agent",
						taskId,
						projectId,
						mcpToken: liveMcpToken,
						providerChoice: activeProvider,
					});
				} else {
					setState({
						kind: "waiting",
						message:
							"Pedido pronto nesta linha do tempo. Envie a frase abaixo no cliente MCP conectado.",
					});
				}
				await update({
					stage: "waiting",
					message: `Projeto pronto no Editor. ${dispatchThisTask ? `Executando com ${providerTitle} na VPS.` : `Esperando ${providerTitle} começar.`}`,
				}).catch(() => {});
				let stage = "";
				const heartbeatGuard = createEditorHeartbeatGuard();
				stopHeartbeat = startBackgroundInterval(() => {
					void update({})
						.then(() => heartbeatGuard.acknowledge())
						.catch((error: unknown) => {
							if (stopped) return;
							if (heartbeatGuard.shouldAbort(error)) abort.abort();
						});
				}, EDITING_HEARTBEAT_MS);
				const outcome = await waitForAgent({
					taskId,
					signal: abort.signal,
					idleLimitMs: AGENT_IDLE_LIMIT_MS,
					providerLabel: providerTitle,
					onProgress: (request) => {
						if (request.status !== "working") return;
						const transcribed =
							stage === "editing" ||
							(request.actions > 2 &&
								request.lastAction !== "transcribe_timeline");
						const next = transcribed ? "editing" : "transcribing";
						if (next !== stage) {
							stage = next;
							void update({
								stage: next,
								message: transcribed
									? `${providerTitle} está montando a edição ao vivo no Editor.`
									: `${providerTitle} está lendo o pedido e analisando o vídeo.`,
							}).catch(() => {});
						}
						if (!stopped)
							setState({
								kind: "working",
								message: `${providerTitle} editando · ${request.actions} ações`,
								detail: request.lastAction,
							});
					},
				});
				if (stopped) {
					cancelRemoteAgent({ keepalive: true });
					releaseLeaseIfNeeded();
					return;
				}
				if (outcome.result === "blocked")
					throw new Error(
						`${providerTitle} não concluiu o pedido: ` +
							outcome.summary.slice(0, 3000),
					);
				if (
					useOperationStore
						.getState()
						.operations.some((operation) => operation.status === "running")
				) {
					throw new Error(
						`${providerTitle} encerrou enquanto uma operação ainda estava em andamento na linha do tempo.`,
					);
				}
				await editor.save.flush();
				verifyRequestedCaptions({ editor, prompt: task.prompt });
				await update({
					status: "review",
					stage: "done",
					message:
						"Edição concluída no Editor. Revise a prévia e a linha do tempo antes de exportar. " +
						outcome.summary.slice(0, 1200),
				});
				completed = true;
				settled = true;
				closeEditRequest(taskId);
				if (!stopped)
					setState({
						kind: "review",
						message:
							"Edição concluída. Revise a timeline e exporte somente quando aprovar.",
						detail: outcome.summary.slice(0, 400),
					});
			} catch (reason) {
				cancelActiveTimelineOperations(editor, taskId);
				cancelRemoteAgent({ keepalive: true });
				if (stopped) {
					releaseLeaseIfNeeded();
					return;
				}
				const message =
					reason instanceof Error
						? reason.message
						: "A edição foi interrompida.";
				if (lease) {
					settled = true;
					await update(
						{
							status: "failed",
							message: message.slice(0, 3900),
						},
						{ keepalive: true },
					).catch(() => {});
				}
				setState({ kind: "error", message });
			} finally {
				stopHeartbeat?.();
			}
		}

		const onPageHide = () => {
			if (!completed && !settled && !userCancelled) {
				stopped = true;
				cancelRemoteAgent({ keepalive: true });
				releaseLeaseIfNeeded();
			}
		};
		window.addEventListener("pagehide", onPageHide);

		void monitor(activeProjectId);
		return () => {
			window.removeEventListener("pagehide", onPageHide);
			cancelCurrentRunRef.current = null;
			stopped = true;
			abort.abort();
			stopHeartbeat?.();
			if (!completed && !settled) {
				cancelActiveTimelineOperations(editor, taskId);
				cancelRemoteAgent({ keepalive: true });
				releaseLeaseIfNeeded();
			}
		};
	}, [editor, taskId]);

	if (!taskId || dismissed) return null;
	const Icon =
		state.kind === "review"
			? CircleCheck
			: state.kind === "error"
				? CircleAlert
				: state.kind === "working"
					? LoaderCircle
					: Sparkles;
	return (
		<div
			aria-live="polite"
			className="fixed top-16 right-4 z-50 flex max-w-sm items-start gap-3 rounded-xl border border-primary/40 bg-background/95 px-4 py-3 shadow-2xl backdrop-blur"
		>
			<Icon
				className={
					"mt-0.5 size-5 " +
					(state.kind === "working" ? "animate-spin " : "") +
					(state.kind === "error" ? "text-destructive" : "text-primary")
				}
			/>
			<div className="min-w-0 flex-1">
				<div className="text-sm font-semibold">{providerLabel} no Editor</div>
				<p className="mt-1 text-xs text-muted-foreground">{state.message}</p>
				{state.kind === "waiting" && (
					<button
						type="button"
						className="mt-2 flex w-full items-center gap-2 rounded-lg bg-muted px-2.5 py-1.5 text-left text-[11px]"
						onClick={() => {
							void navigator.clipboard
								.writeText(AGENT_START_PHRASE)
								.then(() => setCopied(true))
								.catch(() => {});
						}}
					>
						<code className="min-w-0 flex-1 break-words">
							{AGENT_START_PHRASE}
						</code>
						<Copy className="size-3 shrink-0" />
						{copied ? "Copiado" : "Copiar"}
					</button>
				)}
				{state.detail && (
					<p
						className="mt-1 line-clamp-3 text-[11px] text-foreground/80"
						title={state.detail}
					>
						{state.kind === "working" ? "Última ação: " : ""}
						{state.detail}
					</p>
				)}
				{(state.kind === "working" || state.kind === "waiting") && (
					<div className="mt-2 flex items-center justify-end">
						<button
							type="button"
							onClick={() => cancelCurrentRunRef.current?.()}
							className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1 text-[11px] font-medium text-destructive transition-colors hover:bg-destructive/20"
						>
							Cancelar
						</button>
					</div>
				)}
			</div>
			<button
				type="button"
				aria-label="Fechar aviso"
				title="Fechar aviso"
				onClick={() => setDismissed(true)}
				className="text-muted-foreground hover:text-foreground -mr-1 mt-0.5 rounded p-1"
			>
				<X className="size-4" />
			</button>
		</div>
	);
}
