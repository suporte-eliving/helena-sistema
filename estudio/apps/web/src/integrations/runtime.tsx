"use client";

import { useEffect } from "react";
import { useEditor } from "@/editor/use-editor";
import { estudioPath } from "@/lib/estudio-path";
import { isEditingTool, isToolName } from "./catalog";
import { executeEditorTool } from "./editor-adapter";
import {
	IntegrationApiError,
	integrationRequest,
	pollResponseSchema,
	useIntegrationStore,
	connectionSchema,
	settingsSchema,
} from "./client";
import type { ToolReply } from "./server";
import { clearOperations } from "./operations";
import {
	noteAgentAction,
	startBackgroundInterval,
	startBackgroundTimeout,
	touchAgentHeartbeat,
	useEditRequestStore,
} from "./edit-request";

export const EDITOR_HANDOFF_SESSION_KEY = "ai-edita-editor-handoff";

// Unmounting the runtime used to disconnect its session at once. React remounts effects
// right away in development and when the Editor takes over an edit request from the
// guided screen, so that disconnect dropped the session the agent was about to use.
// Disconnects now wait a moment and are cancelled when the same session is picked up
// again.
const DISCONNECT_GRACE_MS = 1500;
const pendingDisconnects = new Map<
	string,
	{ timer: ReturnType<typeof setTimeout>; send: () => void }
>();
// A closing page (tab, or a Queue worker frame being removed) cannot wait for the timer.
if (typeof window !== "undefined")
	window.addEventListener("pagehide", () => {
		for (const [sessionId, pending] of pendingDisconnects) {
			clearTimeout(pending.timer);
			pendingDisconnects.delete(sessionId);
			pending.send();
		}
	});

// The bridge runs one command at a time, so a tool that never settles wedges
// every later command until the tab is reloaded. Stop waiting before the server
// deadline and report the failure so the loop keeps polling.
const TOOL_EXECUTION_TIMEOUT_MS = 60_000;
const HEAVY_TOOL_EXECUTION_TIMEOUT_MS = 120_000;
const HEAVY_SCENE_VISION_TOOLS = new Set<string>([
	"add_custom_scene",
	"add_template_scene",
	"add_scene",
	"place_behind_speaker",
	"add_emphasis_zoom",
]);

async function executeWithTimeout<T>({
	run,
	name,
}: {
	run: () => Promise<T>;
	name: string;
}): Promise<T> {
	const timeoutMs = HEAVY_SCENE_VISION_TOOLS.has(name)
		? HEAVY_TOOL_EXECUTION_TIMEOUT_MS
		: TOOL_EXECUTION_TIMEOUT_MS;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			run(),
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() =>
						reject(
							new Error(
								`A ferramenta ${name} não respondeu a tempo. Mantenha a aba do editor visível e tente de novo. / Tool ${name} did not respond in time. Keep the editor tab visible and retry.`,
							),
						),
					timeoutMs,
				);
			}),
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

function restoreEditorHandoff({ projectId }: { projectId: string }) {
	try {
		const raw = sessionStorage.getItem(EDITOR_HANDOFF_SESSION_KEY);
		if (!raw) return false;
		const value = JSON.parse(raw) as {
			projectId?: unknown;
			connection?: unknown;
		};
		if (value.projectId !== projectId) return false;
		sessionStorage.removeItem(EDITOR_HANDOFF_SESSION_KEY);
		const connection = connectionSchema.safeParse(value.connection);
		if (!connection.success) return false;
		useIntegrationStore.setState({
			connection: connection.data,
			settings: connection.data,
			health: "",
		});
		return true;
	} catch {
		sessionStorage.removeItem(EDITOR_HANDOFF_SESSION_KEY);
		return false;
	}
}

export function IntegrationRuntime({
	preserveSessionOnUnmount = false,
}: {
	preserveSessionOnUnmount?: boolean;
}) {
	const editor = useEditor();
	const connection = useIntegrationStore((state) => state.connection);
	useEffect(() => {
		if (connection) return;
		let stopped = false;
		async function autoConnect() {
			try {
				const activeProjectId = editor.project.getActiveOrNull()?.metadata.id;
				if (
					activeProjectId &&
					restoreEditorHandoff({ projectId: activeProjectId })
				)
					return;
				const response = await fetch(estudioPath("/api/workspace"), {
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						"x-opencut-client": "integrations",
					},
					body: JSON.stringify({ action: "snapshot" }),
				});
				if (!response.ok) return;
				const { settings } = await response.json();
				const projectId = editor.project.getActiveOrNull()?.metadata.id;
				const sceneId = editor.scenes.getActiveSceneOrNull()?.id;
				if (
					stopped ||
					!settings.autoConnect ||
					!projectId ||
					!sceneId ||
					useIntegrationStore.getState().connection
				)
					return;
				const result = connectionSchema.parse(
					await integrationRequest({ action: "connect", projectId, sceneId }),
				);
				if (stopped) {
					void integrationRequest({ action: "disconnect", ...result });
					return;
				}
				useIntegrationStore.setState({
					connection: result,
					settings: result,
					health: "",
				});
			} catch {
				/* Retry when configuration or connectivity changes. */
			}
		}
		void autoConnect();
		const stopAutoConnect = startBackgroundInterval(
			() => void autoConnect(),
			5000,
		);
		return () => {
			stopped = true;
			stopAutoConnect();
		};
	}, [connection, editor, preserveSessionOnUnmount]);
	useEffect(() => {
		if (!connection) return;
		const pendingDisconnect = pendingDisconnects.get(connection.sessionId);
		if (pendingDisconnect) {
			clearTimeout(pendingDisconnect.timer);
			pendingDisconnects.delete(connection.sessionId);
		}
		let stopped = false;
		let stopPollTimer: (() => void) | undefined;
		let completed: { id: string; reply: ToolReply } | null = null;
		let lastSuccess = Date.now();
		let lastSceneId = editor.scenes.getActiveSceneOrNull()?.id;
		const controller = new AbortController();
		const stopHeartbeat = startBackgroundInterval(() => {
			void integrationRequest({
				action: "heartbeat",
				...connection,
			}).catch((error) => {
				if (
					error instanceof IntegrationApiError &&
					[401, 409].includes(error.status) &&
					useIntegrationStore.getState().connection?.sessionId ===
						connection.sessionId
				)
					useIntegrationStore.setState({ connection: null, health: "" });
			});
		}, 10_000);
		const unsubscribe = useIntegrationStore.subscribe((current, previous) => {
			if (previous.settings.allowEdits && !current.settings.allowEdits)
				clearOperations();
		});
		async function tick() {
			try {
				if (completed) {
					await integrationRequest({
						action: "result",
						...connection,
						...completed,
						signal: controller.signal,
					});
					completed = null;
				}
				const projectId = editor.project.getActiveOrNull()?.metadata.id;
				const sceneId = editor.scenes.getActiveSceneOrNull()?.id;
				if (!projectId || !sceneId) return;
				if (sceneId !== lastSceneId) {
					clearOperations();
					lastSceneId = sceneId;
				}
				const result = pollResponseSchema.parse(
					await integrationRequest({
						action: "poll",
						...connection,
						projectId,
						sceneId,
						focused: document.hasFocus(),
						awaitingAgent: (() => {
							const request = useEditRequestStore.getState().request;
							return Boolean(
								request &&
									request.projectId === projectId &&
									request.status !== "finished",
							);
						})(),
						signal: controller.signal,
					}),
				);
				if (stopped) return;
				const { job } = result;
				useIntegrationStore.setState({
					settings: settingsSchema.parse(result),
				});
				lastSuccess = Date.now();
				useIntegrationStore.setState({ health: "", lastPollAt: lastSuccess });
				if (job) {
					let reply: ToolReply;
					try {
						const current = useIntegrationStore.getState();
						if (job.expiresAt <= Date.now())
							throw new Error("Command expired before execution.");
						if (
							job.projectId !== editor.project.getActiveOrNull()?.metadata.id ||
							job.sceneId !== editor.scenes.getActiveSceneOrNull()?.id
						)
							throw new Error(
								"Project or scene changed. Read the editor state again.",
							);
						if (!isToolName(job.name)) throw new Error("Unknown editor tool.");
						if (
							current.connection?.sessionId !== connection?.sessionId ||
							(isEditingTool(job.name) && !current.settings.allowEdits) ||
							(job.name === "inspect_frames" &&
								!current.settings.shareFramesWithAgents)
						)
							throw new Error("Permission revoked in Integrations.");
						reply = {
							ok: true,
							data: await executeWithTimeout({
								name: job.name,
								run: () =>
									executeEditorTool({
										editor,
										name: job.name,
										input: job.args,
										source: job.source,
									}),
							}),
						};
					} catch (error) {
						reply = {
							ok: false,
							error:
								error instanceof Error
									? error.message.slice(0, 2000)
									: "Editor command failed.",
						};
					}
					if (
						new TextEncoder().encode(JSON.stringify(reply)).byteLength > 200000
					)
						reply = {
							ok: false,
							error:
								"Result too large for the bridge. For get_operation, request a smaller limit. Completed work has not been undone; do not repeat edits.",
						};
					useIntegrationStore.getState().addActivity({ job, reply });
					if (job.name === "get_operation") {
						touchAgentHeartbeat();
					} else {
						noteAgentAction(job.name);
					}
					completed = { id: job.id, reply };
					await integrationRequest({
						action: "result",
						...connection,
						...completed,
						signal: controller.signal,
					});
					completed = null;
				}
			} catch (error) {
				if (stopped) return;
				useIntegrationStore.setState({
					health: error instanceof Error ? error.message : "Connection failed.",
				});
				if (
					(error instanceof IntegrationApiError &&
						[401, 409].includes(error.status)) ||
					Date.now() - lastSuccess > 70_000
				)
					useIntegrationStore.setState({ connection: null });
			} finally {
				if (!stopped)
					stopPollTimer = startBackgroundTimeout(() => void tick(), 750);
			}
		}
		void tick();
		return () => {
			stopped = true;
			unsubscribe();
			if (preserveSessionOnUnmount) {
				stopHeartbeat();
				stopPollTimer?.();
				controller.abort();
				return;
			}
			stopHeartbeat();
			stopPollTimer?.();
			controller.abort();
			const { sessionId } = connection;
			const previous = pendingDisconnects.get(sessionId);
			if (previous) clearTimeout(previous.timer);
			const send = () => {
				clearOperations();
				void fetch(estudioPath("/api/integrations"), {
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						"x-opencut-client": "integrations",
					},
					body: JSON.stringify({ action: "disconnect", ...connection }),
					keepalive: true,
				}).catch(() => {});
				if (useIntegrationStore.getState().connection?.sessionId === sessionId)
					useIntegrationStore.setState({ connection: null });
			};
			pendingDisconnects.set(sessionId, {
				send,
				timer: setTimeout(() => {
					pendingDisconnects.delete(sessionId);
					send();
				}, DISCONNECT_GRACE_MS),
			});
		};
	}, [connection, editor]);
	return null;
}
