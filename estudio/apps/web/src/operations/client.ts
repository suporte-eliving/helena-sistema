"use client";
import { useEffect } from "react";
import { create } from "zustand";
import {
	crmEstudioAiPath,
	estudioPath,
	extractApiErrorMessage,
} from "@/lib/estudio-path";
import type {
	ContentAsset,
	CrmAiAccountsDiagnostics,
	WorkspaceSnapshot,
} from "./types";

export { crmEstudioAiPath, estudioPath };

type CrmEnvelope<T> = {
	data?: T;
	error?: { code?: string; message?: string } | string;
};

function unwrapCrmEnvelope<T>({
	responseOk,
	payload,
}: {
	responseOk: boolean;
	payload: CrmEnvelope<T> | null;
}): T {
	if (!responseOk || !payload || payload.data === undefined) {
		const rawError = payload?.error;
		const msg =
			typeof rawError === "string"
				? rawError
				: rawError?.message ||
					"Não foi possível comunicar com o cofre de IA da empresa.";
		throw new Error(msg);
	}
	return payload.data;
}

export async function crmAiGet<T = CrmAiAccountsDiagnostics>(
	query = "",
): Promise<T> {
	const response = await fetch(crmEstudioAiPath(query), {
		method: "GET",
		cache: "no-store",
	});
	const payload = (await response
		.json()
		.catch(() => null)) as CrmEnvelope<T> | null;
	return unwrapCrmEnvelope<T>({ responseOk: response.ok, payload });
}

export async function crmAiPost<T = unknown>(
	body: Record<string, unknown>,
	options?: { keepalive?: boolean },
): Promise<T> {
	const response = await fetch(crmEstudioAiPath(), {
		method: "POST",
		cache: "no-store",
		headers: {
			"Content-Type": "application/json",
		},
		body: JSON.stringify(body),
		...(options?.keepalive ? { keepalive: true } : {}),
	});
	const payload = (await response
		.json()
		.catch(() => null)) as CrmEnvelope<T> | null;
	return unwrapCrmEnvelope<T>({ responseOk: response.ok, payload });
}

export const useCrmAiAccounts = create<{
	accounts: CrmAiAccountsDiagnostics | null;
	loading: boolean;
	error: string;
	refreshAccounts: () => Promise<CrmAiAccountsDiagnostics | null>;
	setAccounts: (next: CrmAiAccountsDiagnostics | null) => void;
}>((set) => ({
	accounts: null,
	loading: false,
	error: "",
	setAccounts: (accounts) => set({ accounts, error: "" }),
	refreshAccounts: async () => {
		set({ loading: true });
		try {
			const accounts = await crmAiGet<CrmAiAccountsDiagnostics>();
			set({ accounts, loading: false, error: "" });
			return accounts;
		} catch (error) {
			set({
				loading: false,
				error:
					error instanceof Error
						? error.message
						: "Não foi possível consultar as contas de IA.",
			});
			return null;
		}
	},
}));

export async function workspaceRequest<T = unknown>(
	body: Record<string, unknown>,
	options?: { keepalive?: boolean },
): Promise<T> {
	const response = await fetch(estudioPath("/api/workspace"), {
		method: "POST",
		cache: "no-store",
		headers: {
			"Content-Type": "application/json",
			"x-opencut-client": "integrations",
		},
		body: JSON.stringify(body),
		...(options?.keepalive ? { keepalive: true } : {}),
	});
	const result: unknown = await response.json().catch(() => null);
	if (!response.ok)
		throw new Error(
			extractApiErrorMessage(
				result,
				`Não foi possível concluir a operação (HTTP ${response.status}).`,
			),
		);
	// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Typed local transport boundary; all mutation inputs are validated by the server.
	return result as T;
}
export const useWorkspace = create<{
	data: WorkspaceSnapshot | null;
	error: string;
	accountId: string;
	refresh: () => Promise<void>;
	selectAccount: (id: string) => void;
}>((set, get) => ({
	data: null,
	error: "",
	accountId: "",
	selectAccount: (accountId) => set({ accountId }),
	refresh: async () => {
		try {
			const data = await workspaceRequest<WorkspaceSnapshot>({
				action: "snapshot",
			});
			const current = get().accountId;
			set({
				data,
				error: "",
				accountId: data.accounts.some((a) => a.id === current)
					? current
					: data.accounts[0]?.id || "",
			});
		} catch (error) {
			set({
				error:
					error instanceof Error ? error.message : "Servidor indisponível.",
			});
		}
	},
}));

let pollingSubscribers = 0;
let pollingTimer: ReturnType<typeof setInterval> | null = null;

export function useWorkspacePolling() {
	useEffect(() => {
		pollingSubscribers += 1;
		if (pollingSubscribers === 1) {
			void useWorkspace.getState().refresh();
			pollingTimer = setInterval(() => {
				void useWorkspace.getState().refresh();
			}, 4000);
		}
		return () => {
			pollingSubscribers = Math.max(0, pollingSubscribers - 1);
			if (pollingSubscribers === 0 && pollingTimer !== null) {
				clearInterval(pollingTimer);
				pollingTimer = null;
			}
		};
	}, []);
}
export async function uploadAsset({
	file,
	kind,
	projectId,
}: {
	file: File;
	kind: "source" | "export";
	projectId?: string;
}): Promise<ContentAsset> {
	if (file.size > 500 * 1024 * 1024)
		throw new Error("O limite por vídeo é 500 MB.");
	const response = await fetch(estudioPath("/api/workspace/assets"), {
		method: "POST",
		headers: {
			"x-opencut-client": "integrations",
			"Content-Type": file.type || "video/mp4",
			"x-ai-filename": encodeURIComponent(file.name),
			"x-ai-kind": kind,
			...(projectId ? { "x-ai-project": projectId } : {}),
		},
		body: file,
	});
	const result: unknown = await response.json().catch(() => null);
	if (!response.ok)
		throw new Error(
			extractApiErrorMessage(
				result,
				`Falha ao enviar vídeo (HTTP ${response.status}).`,
			),
		);
	await useWorkspace.getState().refresh();
	// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Validated asset payload returned by /api/workspace/assets.
	return result as ContentAsset;
}

export function assetUrl(id: string) {
	return estudioPath(`/api/workspace/assets?id=${encodeURIComponent(id)}`);
}

export function canSendToWhatsapp() {
	return typeof window !== "undefined" && window.parent !== window;
}

export function requestWhatsappSend({
	assetId,
	assetName,
}: {
	assetId: string;
	assetName: string;
}) {
	if (typeof window === "undefined" || window.parent === window) return;
	window.parent.postMessage(
		{
			type: "estudio:send-whatsapp",
			assetId,
			assetName,
		},
		window.location.origin,
	);
}
export const statusLabel: Record<string, string> = {
	queued: "Na fila",
	editing: "Editando",
	review: "Revisão",
	failed: "Falhou",
	cancelled: "Cancelado",
	scheduled: "Agendado",
	uploading: "Enviando",
	processing: "Processando na Meta",
	publishing: "Publicando",
	published: "Publicado",
	needs_review: "Conferir no Instagram",
	connected: "Conectado",
	unverified: "Validar conexão",
	error: "Conexão com erro",
};
