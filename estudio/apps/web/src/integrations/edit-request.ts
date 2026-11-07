"use client";

import { create } from "zustand";
import { z } from "zod";

/**
 * An edit a person asked for in the app ("Novo conteúdo") and handed to the
 * agent connected over MCP. The app prepares the project, the agent reads the
 * request with get_edit_request, edits with the editor tools and closes it with
 * finish_edit_request; the app then checks the save and delivers the result.
 */
export type EditRequest = {
	taskId: string;
	projectId: string;
	/** What the person asked for, exactly as the intake wrote it. */
	brief: string;
	/** true: the app renders the MP4 after the agent finishes. */
	autoRender: boolean;
	status: "waiting" | "working" | "finished";
	createdAt: number;
	/** Tool calls the agent has run on this request. */
	actions: number;
	lastAction?: string;
	lastActionAt?: number;
	outcome?: { result: "done" | "blocked"; summary: string };
};

const storedSchema = z.object({
	taskId: z.string(),
	projectId: z.string(),
	brief: z.string(),
	autoRender: z.boolean(),
});

const KEY_PREFIX = "ai-edita-edit-request:";

export const useEditRequestStore = create<{ request: EditRequest | null }>()(
	() => ({ request: null }),
);

/** Opens a request in this tab; survives the guided screen → Editor handoff and a reload. */
export function openEditRequest(
	input: Pick<EditRequest, "taskId" | "projectId" | "brief" | "autoRender">,
) {
	try {
		sessionStorage.setItem(KEY_PREFIX + input.taskId, JSON.stringify(input));
	} catch {
		/* Private mode: the request still lives in memory for this page. */
	}
	const current = useEditRequestStore.getState().request;
	if (current?.taskId === input.taskId && current.status !== "finished")
		return current;
	const request: EditRequest = {
		...input,
		status: "waiting",
		createdAt: Date.now(),
		actions: 0,
	};
	useEditRequestStore.setState({ request });
	return request;
}

/** Picks up a request written by the guided screen before it opened the Editor. */
export function restoreEditRequest({
	taskId,
	projectId,
}: {
	taskId: string;
	projectId: string;
}) {
	const current = useEditRequestStore.getState().request;
	if (current?.taskId === taskId) return current;
	try {
		const stored = storedSchema.safeParse(
			JSON.parse(sessionStorage.getItem(KEY_PREFIX + taskId) ?? "null"),
		);
		if (!stored.success || stored.data.projectId !== projectId) return null;
		return openEditRequest(stored.data);
	} catch {
		return null;
	}
}

export function closeEditRequest(taskId: string) {
	try {
		sessionStorage.removeItem(KEY_PREFIX + taskId);
	} catch {
		/* Nothing stored. */
	}
	if (useEditRequestStore.getState().request?.taskId === taskId)
		useEditRequestStore.setState({ request: null });
}

/** Counts a tool call the agent ran, so the person sees the edit moving. */
export function noteAgentAction(tool: string) {
	const request = useEditRequestStore.getState().request;
	if (!request || request.status === "finished") return;
	useEditRequestStore.setState({
		request: {
			...request,
			status: "working",
			actions: request.actions + 1,
			lastAction: tool,
			lastActionAt: Date.now(),
		},
	});
}

/** Refreshes agent liveness (e.g. get_operation polling) without inflating the action counter. */
export function touchAgentHeartbeat() {
	const request = useEditRequestStore.getState().request;
	if (!request || request.status === "finished") return;
	useEditRequestStore.setState({
		request: {
			...request,
			lastActionAt: Date.now(),
		},
	});
}

type BackgroundTimerEntry = {
	kind: "interval" | "timeout";
	delayMs: number;
	callback: () => void;
	fallbackHandle?: ReturnType<typeof setInterval> | ReturnType<typeof setTimeout>;
};

const WORKER_TIMER_SOURCE = `
const timers = new Map();
self.onmessage = (event) => {
	const data = event.data || {};
	if (data.cmd === "start") {
		const prev = timers.get(data.id);
		if (prev) { clearInterval(prev.h); clearTimeout(prev.h); }
		if (data.kind === "timeout") {
			const h = setTimeout(() => { timers.delete(data.id); self.postMessage({ id: data.id }); }, data.ms);
			timers.set(data.id, { kind: "timeout", h });
		} else {
			const h = setInterval(() => { self.postMessage({ id: data.id }); }, data.ms);
			timers.set(data.id, { kind: "interval", h });
		}
	} else if (data.cmd === "stop") {
		const prev = timers.get(data.id);
		if (prev) {
			if (prev.kind === "timeout") clearTimeout(prev.h);
			else clearInterval(prev.h);
			timers.delete(data.id);
		}
	}
};
self.postMessage({ ready: true });
`;

let sharedTimerWorker: Worker | null = null;
let sharedTimerWorkerFailed = false;
let nextTimerId = 1;
const activeBackgroundTimers = new Map<number, BackgroundTimerEntry>();

function attachFallbackHandle(id: number, entry: BackgroundTimerEntry) {
	if (entry.fallbackHandle !== undefined) return;
	if (entry.kind === "timeout") {
		entry.fallbackHandle = globalThis.setTimeout(() => {
			activeBackgroundTimers.delete(id);
			entry.callback();
		}, entry.delayMs);
	} else {
		entry.fallbackHandle = globalThis.setInterval(() => {
			entry.callback();
		}, entry.delayMs);
	}
}

function disableSharedTimerWorker() {
	if (sharedTimerWorkerFailed) return;
	sharedTimerWorkerFailed = true;
	if (sharedTimerWorker) {
		try {
			sharedTimerWorker.terminate();
		} catch {
			/* Ignore worker termination failures. */
		}
		sharedTimerWorker = null;
	}
	for (const [id, entry] of activeBackgroundTimers) {
		attachFallbackHandle(id, entry);
	}
}

function ensureSharedTimerWorker(): Worker | null {
	if (sharedTimerWorkerFailed) return null;
	if (sharedTimerWorker) return sharedTimerWorker;
	if (
		typeof window === "undefined" ||
		typeof Worker === "undefined" ||
		typeof Blob === "undefined" ||
		typeof URL === "undefined" ||
		typeof URL.createObjectURL !== "function"
	) {
		sharedTimerWorkerFailed = true;
		return null;
	}
	let blobUrl = "";
	try {
		blobUrl = URL.createObjectURL(
			new Blob([WORKER_TIMER_SOURCE], { type: "application/javascript" }),
		);
		const worker = new Worker(blobUrl);
		let workerReady = false;
		const readyGuard = window.setTimeout(() => {
			if (!workerReady) disableSharedTimerWorker();
		}, 1500);
		worker.onmessage = (event: MessageEvent<{ id?: number; ready?: boolean }>) => {
			if (event.data?.ready) {
				workerReady = true;
				window.clearTimeout(readyGuard);
				if (blobUrl) {
					URL.revokeObjectURL(blobUrl);
					blobUrl = "";
				}
				return;
			}
			const id = event.data?.id;
			if (typeof id !== "number") return;
			const entry = activeBackgroundTimers.get(id);
			if (!entry) return;
			if (entry.kind === "timeout") activeBackgroundTimers.delete(id);
			entry.callback();
		};
		worker.onerror = (event) => {
			event.preventDefault();
			window.clearTimeout(readyGuard);
			if (blobUrl) {
				URL.revokeObjectURL(blobUrl);
				blobUrl = "";
			}
			disableSharedTimerWorker();
		};
		sharedTimerWorker = worker;
		return worker;
	} catch {
		if (blobUrl) URL.revokeObjectURL(blobUrl);
		disableSharedTimerWorker();
		return null;
	}
}

function scheduleBackgroundTimer({
	kind,
	callback,
	delayMs,
}: {
	kind: "interval" | "timeout";
	callback: () => void;
	delayMs: number;
}): () => void {
	const id = nextTimerId++;
	const entry: BackgroundTimerEntry = {
		kind,
		delayMs: Math.max(0, delayMs),
		callback,
	};
	activeBackgroundTimers.set(id, entry);
	const worker = ensureSharedTimerWorker();
	if (worker) {
		try {
			worker.postMessage({ cmd: "start", id, kind, ms: entry.delayMs });
		} catch {
			disableSharedTimerWorker();
			attachFallbackHandle(id, entry);
		}
	} else {
		attachFallbackHandle(id, entry);
	}
	return () => {
		const current = activeBackgroundTimers.get(id);
		if (!current) return;
		activeBackgroundTimers.delete(id);
		if (current.fallbackHandle !== undefined) {
			if (current.kind === "timeout") clearTimeout(current.fallbackHandle);
			else clearInterval(current.fallbackHandle);
		}
		if (sharedTimerWorker && !sharedTimerWorkerFailed) {
			try {
				sharedTimerWorker.postMessage({ cmd: "stop", id });
			} catch {
				/* Ignore postMessage on closing worker. */
			}
		}
	};
}

/**
 * Interval immune to Chrome Intensive Timer Throttling (60s) when the tab is in the background.
 * Uses a shared Blob Web Worker and falls back cleanly to window.setInterval if blocked by CSP.
 */
export function startBackgroundInterval(
	callback: () => void,
	delayMs: number,
): () => void {
	return scheduleBackgroundTimer({ kind: "interval", callback, delayMs });
}

/**
 * Timeout immune to background tab throttling for short poll loops.
 */
export function startBackgroundTimeout(
	callback: () => void,
	delayMs: number,
): () => void {
	return scheduleBackgroundTimer({ kind: "timeout", callback, delayMs });
}

export function finishEditRequest(outcome: NonNullable<EditRequest["outcome"]>) {
	const request = useEditRequestStore.getState().request;
	if (!request) return null;
	const finished: EditRequest = { ...request, status: "finished", outcome };
	useEditRequestStore.setState({ request: finished });
	return finished;
}

/** Resolves when the agent closes the request; rejects on abort or when it goes quiet. */
export function waitForAgent({
	taskId,
	signal,
	idleLimitMs,
	waitingLimitMs = 90_000,
	providerLabel = "O agente",
	onProgress,
}: {
	taskId: string;
	signal: AbortSignal;
	/** Longest silence tolerated once the agent has started working. */
	idleLimitMs: number;
	/** Longest wait tolerated before the agent runs its first tool. */
	waitingLimitMs?: number;
	providerLabel?: string;
	onProgress?: (request: EditRequest) => void;
}) {
	return new Promise<NonNullable<EditRequest["outcome"]>>((resolve, reject) => {
		let stopTimer: (() => void) | undefined;
		const stop = () => {
			stopTimer?.();
			stopTimer = undefined;
			unsubscribe();
			signal.removeEventListener("abort", aborted);
		};
		const aborted = () => {
			stop();
			reject(new Error("Edição interrompida."));
		};
		const inspect = () => {
			const request = useEditRequestStore.getState().request;
			if (!request || request.taskId !== taskId) return;
			if (request.status === "finished" && request.outcome) {
				stop();
				resolve(request.outcome);
				return;
			}
			onProgress?.(request);
			if (
				request.status === "waiting" &&
				Date.now() - request.createdAt > waitingLimitMs
			) {
				stop();
				reject(
					new Error(
						`${providerLabel} não iniciou a edição dentro do tempo esperado (90s). Verifique a conexão em Configurações → Integrações e tente novamente.`,
					),
				);
				return;
			}
			if (
				request.status === "working" &&
				request.lastActionAt &&
				Date.now() - request.lastActionAt > idleLimitMs
			) {
				stop();
				reject(
					new Error(
						`${providerLabel} parou de responder antes de concluir o pedido. O projeto parcial foi preservado para revisão ou nova tentativa.`,
					),
				);
			}
		};
		const unsubscribe = useEditRequestStore.subscribe(inspect);
		stopTimer = startBackgroundInterval(inspect, 5000);
		signal.addEventListener("abort", aborted, { once: true });
		if (signal.aborted) aborted();
		else inspect();
	});
}

/** true while the agent is in the middle of a request in this tab. */
export function useAgentBusy() {
	return useEditRequestStore(
		(state) => state.request?.status === "working",
	);
}
