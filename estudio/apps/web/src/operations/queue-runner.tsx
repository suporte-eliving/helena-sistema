"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { create } from "zustand";
import { EDITING_LEASE_MS, shouldStartQueuedEdit } from "./editor-liveness.mjs";
import {
	estudioPath,
	useWorkspace,
	useWorkspacePolling,
} from "./client";

const STALE_MS = EDITING_LEASE_MS;
// Um único vídeo enviado ao Editor tem esta janela para ser assumido pela aba antes de a fila pegá-lo.
const EDITOR_CLAIM_MS = 120000;

function isBrowserEngine(engine?: string) {
	return engine !== "hermes_picsart";
}

function isWorkerFramePath(pathValue?: string | null): boolean {
	if (!pathValue) return false;
	return (
		pathValue.endsWith("/fila/work") || pathValue.includes("/fila/work")
	);
}

function isQueueSlotPath(pathValue?: string | null): boolean {
	if (!pathValue) return false;
	const clean = pathValue.replace(/\/+$/, "");
	return clean === "/fila" || clean.endsWith("/fila");
}

export const useQueueRunnerStore = create<{
	workerId: string;
	requestedTaskId: string;
	error: string;
	setWorkerId: (workerId: string) => void;
	setRequestedTaskId: (requestedTaskId: string) => void;
	setError: (error: string) => void;
}>((set) => ({
	workerId: "",
	requestedTaskId: "",
	error: "",
	setWorkerId: (workerId) => set({ workerId }),
	setRequestedTaskId: (requestedTaskId) => set({ requestedTaskId }),
	setError: (error) => set({ error }),
}));

type SlotRect = {
	top: number;
	left: number;
	width: number;
	height: number;
};

/**
 * Mantém a fila de edição ativa em qualquer rota autenticada do Estúdio sem
 * desmontar nem reparentar o iframe do motor de edição quando a pessoa troca de aba.
 */
export function GlobalEditQueueHost() {
	const pathname = usePathname();
	const windowPathname =
		typeof window !== "undefined" ? window.location.pathname : "";
	const isWorkerFrameRoute =
		isWorkerFramePath(pathname) || isWorkerFramePath(windowPathname);
	if (isWorkerFrameRoute) return null;
	return <GlobalEditQueueHostInner pathname={pathname || windowPathname} />;
}

function GlobalEditQueueHostInner({ pathname }: { pathname: string }) {
	useWorkspacePolling();
	const { data, refresh } = useWorkspace();
	const workerId = useQueueRunnerStore((state) => state.workerId);
	const requestedTaskId = useQueueRunnerStore((state) => state.requestedTaskId);
	const setWorkerId = useQueueRunnerStore((state) => state.setWorkerId);
	const setError = useQueueRunnerStore((state) => state.setError);
	const [slotRect, setSlotRect] = useState<SlotRect | null>(null);

	useEffect(() => {
		if (!requestedTaskId || workerId || !data || data.nativeServerWorker) return;
		const task = data.tasks.find(
			(candidate) => candidate.id === requestedTaskId,
		);
		if (!task || !shouldStartQueuedEdit(task, data.settings)) return;
		const timer = setTimeout(() => setWorkerId(task.id), 0);
		return () => clearTimeout(timer);
	}, [data, requestedTaskId, workerId, setWorkerId]);

	useEffect(() => {
		if (!workerId && data?.settings.allowEdits && !data.nativeServerWorker) {
			const next = data.tasks.some(
				(t) =>
					isBrowserEngine(t.engine) &&
					t.status === "editing" &&
					Date.now() - Date.parse(t.updatedAt) < STALE_MS,
			)
				? undefined
				: data.tasks.find(
						(t) =>
							shouldStartQueuedEdit(t, data.settings) &&
							!(
								t.openInEditor && !t.manualStartRequested &&
								t.id !== requestedTaskId &&
								Date.now() - Date.parse(t.createdAt) < EDITOR_CLAIM_MS
							),
					);
			if (next) {
				const timer = setTimeout(() => setWorkerId(next.id), 0);
				return () => clearTimeout(timer);
			}
		}
	}, [data, workerId, requestedTaskId, setWorkerId]);

	useEffect(() => {
		if (!workerId || !data) return;
		const task = data.tasks.find((candidate) => candidate.id === workerId);
		if (!task || !["queued", "editing"].includes(task.status)) {
			const timer = setTimeout(() => setWorkerId(""), 0);
			return () => clearTimeout(timer);
		}
	}, [data, workerId, setWorkerId]);

	useEffect(() => {
		if (!data) return;
		const editingBrowserTasks = data.tasks.filter(
			(t) => isBrowserEngine(t.engine) && t.status === "editing",
		);
		if (editingBrowserTasks.length === 0) return;

		const nowMs = Date.now();
		const staleTasks = editingBrowserTasks.filter((t) => {
			const lastSeen = Date.parse(t.updatedAt);
			return !Number.isFinite(lastSeen) || nowMs - lastSeen >= STALE_MS;
		});

		if (staleTasks.length > 0) {
			const timer = setTimeout(() => {
				if (workerId && staleTasks.some((t) => t.id === workerId)) {
					setWorkerId("");
				}
				void refresh().catch((reason: unknown) => {
					setError(
						reason instanceof Error ? reason.message : "A tarefa parou.",
					);
				});
			}, 150);
			return () => clearTimeout(timer);
		}

		const nextDelay = Math.min(
			...editingBrowserTasks.map((t) => {
				const lastSeen = Date.parse(t.updatedAt);
				const elapsed = Number.isFinite(lastSeen) ? nowMs - lastSeen : STALE_MS;
				return Math.max(250, STALE_MS - elapsed + 500);
			}),
		);
		const expiryTimer = setTimeout(() => {
			const latestWorkerId = useQueueRunnerStore.getState().workerId;
			const latestTasks = useWorkspace.getState().data?.tasks ?? [];
			if (
				latestWorkerId &&
				latestTasks.some((t) => {
					if (t.id !== latestWorkerId || t.status !== "editing") return false;
					const lastSeen = Date.parse(t.updatedAt);
					return (
						!Number.isFinite(lastSeen) || Date.now() - lastSeen >= STALE_MS
					);
				})
			) {
				setWorkerId("");
			}
			void refresh().catch((reason: unknown) => {
				setError(reason instanceof Error ? reason.message : "A tarefa parou.");
			});
		}, nextDelay);
		return () => clearTimeout(expiryTimer);
	}, [data, workerId, refresh, setWorkerId, setError]);

	useEffect(() => {
		const receive = (event: MessageEvent) => {
			if (
				event.origin !== window.location.origin ||
				event.data?.type !== "edit-worker-finished" ||
				event.data.taskId !== workerId
			)
				return;
			void refresh().then(() => setWorkerId(""));
		};
		window.addEventListener("message", receive);
		return () => window.removeEventListener("message", receive);
	}, [workerId, refresh, setWorkerId]);

	useWakeLock(Boolean(workerId));

	useEffect(() => {
		if (!workerId) return;
		const warn = (event: BeforeUnloadEvent) => {
			event.preventDefault();
		};
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	}, [workerId]);

	const isQueueRoute = isQueueSlotPath(pathname);

	useEffect(() => {
		if (!workerId || !isQueueRoute) {
			setSlotRect(null);
			return;
		}
		let rafId = 0;
		let observedElement: HTMLElement | null = null;
		const resizeObserver =
			typeof ResizeObserver !== "undefined"
				? new ResizeObserver(() => scheduleMeasure())
				: null;

		const measure = () => {
			const slot = document.getElementById("ops-queue-live-slot");
			if (slot !== observedElement) {
				if (observedElement && resizeObserver) {
					resizeObserver.unobserve(observedElement);
				}
				observedElement = slot;
				if (slot && resizeObserver) {
					resizeObserver.observe(slot);
				}
			}
			if (!slot) {
				setSlotRect(null);
				return;
			}
			const rect = slot.getBoundingClientRect();
			const visible =
				rect.width >= 16 &&
				rect.height >= 16 &&
				rect.bottom > 0 &&
				rect.right > 0 &&
				rect.top < window.innerHeight &&
				rect.left < window.innerWidth;
			if (!visible) {
				setSlotRect(null);
				return;
			}
			setSlotRect((prev) =>
				prev &&
				Math.abs(prev.top - rect.top) < 0.5 &&
				Math.abs(prev.left - rect.left) < 0.5 &&
				Math.abs(prev.width - rect.width) < 0.5 &&
				Math.abs(prev.height - rect.height) < 0.5
					? prev
					: {
							top: rect.top,
							left: rect.left,
							width: rect.width,
							height: rect.height,
						},
			);
		};

		const scheduleMeasure = () => {
			if (rafId) cancelAnimationFrame(rafId);
			rafId = requestAnimationFrame(() => {
				rafId = 0;
				measure();
			});
		};

		measure();
		window.addEventListener("resize", scheduleMeasure);
		window.addEventListener("scroll", scheduleMeasure, {
			capture: true,
			passive: true,
		});
		const mutationObserver =
			typeof MutationObserver !== "undefined"
				? new MutationObserver(() => scheduleMeasure())
				: null;
		mutationObserver?.observe(document.body, {
			childList: true,
			subtree: true,
		});

		return () => {
			if (rafId) cancelAnimationFrame(rafId);
			window.removeEventListener("resize", scheduleMeasure);
			window.removeEventListener("scroll", scheduleMeasure, {
				capture: true,
			});
			resizeObserver?.disconnect();
			mutationObserver?.disconnect();
		};
	}, [workerId, isQueueRoute, data]);

	if (!workerId) return null;

	const onQueueSlot = Boolean(isQueueRoute && slotRect);
	const frameContainerStyle: React.CSSProperties =
		onQueueSlot && slotRect
			? {
					position: "fixed",
					top: slotRect.top,
					left: slotRect.left,
					width: slotRect.width,
					height: slotRect.height,
					borderRadius: 12,
					overflow: "hidden",
					zIndex: 20,
					opacity: 1,
					pointerEvents: "auto",
				}
			: {
					position: "fixed",
					right: 8,
					bottom: 8,
					width: 240,
					height: 380,
					opacity: 0.001,
					pointerEvents: "none",
					zIndex: -1,
					overflow: "hidden",
				};

	return (
		<div style={frameContainerStyle} aria-hidden={!onQueueSlot}>
			<EditWorkerFrame
				taskId={workerId}
				style={{ width: "100%", height: "100%", border: 0, display: "block" }}
			/>
		</div>
	);
}

/**
 * Compatibilidade de API: consome o estado global do host da fila.
 */
export function useEditQueueRunner({
	requestedTaskId = "",
	onError,
}: {
	requestedTaskId?: string;
	onError?: (message: string) => void;
} = {}) {
	const workerId = useQueueRunnerStore((state) => state.workerId);
	const error = useQueueRunnerStore((state) => state.error);
	const setRequestedTaskId = useQueueRunnerStore(
		(state) => state.setRequestedTaskId,
	);
	useEffect(() => {
		setRequestedTaskId(requestedTaskId);
		return () => {
			if (requestedTaskId) setRequestedTaskId("");
		};
	}, [requestedTaskId, setRequestedTaskId]);
	useEffect(() => {
		if (error && onError) onError(error);
	}, [error, onError]);
	return { workerId };
}

export function EditWorkerFrame({
	taskId,
	style,
	className,
}: {
	taskId: string;
	style?: React.CSSProperties;
	className?: string;
}) {
	return (
		<iframe
			key={taskId}
			src={estudioPath("/fila/work?task=" + encodeURIComponent(taskId))}
			title="Motor de edição"
			className={className}
			style={style}
			allow="autoplay"
		/>
	);
}

/** Mantém a tela ativa enquanto a fila processa no navegador (melhor esforço). */
export function useWakeLock(active: boolean) {
	useEffect(() => {
		if (!active || !("wakeLock" in navigator)) return;
		let lock: WakeLockSentinel | undefined;
		let cancelled = false;
		const request = () =>
			navigator.wakeLock
				.request("screen")
				.then((sentinel) => {
					if (cancelled) void sentinel.release();
					else lock = sentinel;
				})
				.catch(() => {});
		void request();
		const visible = () => {
			if (document.visibilityState === "visible" && (!lock || lock.released))
				void request();
		};
		document.addEventListener("visibilitychange", visible);
		return () => {
			cancelled = true;
			document.removeEventListener("visibilitychange", visible);
			void lock?.release().catch(() => {});
		};
	}, [active]);
}
