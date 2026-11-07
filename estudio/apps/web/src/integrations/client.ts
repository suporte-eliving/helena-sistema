"use client";

import { create } from "zustand";
import { z } from "zod";
import { estudioPath, extractApiErrorMessage } from "@/lib/estudio-path";
import { isToolName, type ToolName } from "./catalog";
import type { BridgeJob, ToolReply } from "./server";

export type Connection = {
	sessionId: string;
	controlToken: string;
	mcpToken: string;
	nodePath: string;
	scriptPath: string;
};
export type Settings = {
	allowEdits: boolean;
	shareFramesWithAgents: boolean;
};
type Activity = {
	id: string;
	time: string;
	source: string;
	tool: string;
	ok: boolean;
	error?: string;
};

export const settingsSchema = z.object({
	allowEdits: z.boolean(),
	shareFramesWithAgents: z.boolean().default(false),
});
export const connectionSchema = settingsSchema.extend({
	sessionId: z.string().uuid(),
	controlToken: z.string(),
	mcpToken: z.string(),
	nodePath: z.string(),
	scriptPath: z.string(),
});
export const pollResponseSchema = z.object({
	...settingsSchema.shape,
	job: z
		.object({
			id: z.string().uuid(),
			name: z.custom<ToolName>(
				(value) => typeof value === "string" && isToolName(value),
			),
			args: z.unknown(),
			projectId: z.string(),
			sceneId: z.string(),
			expiresAt: z.number(),
			source: z.literal("MCP"),
		})
		.nullable(),
});

export class IntegrationApiError extends Error {
	// eslint-disable-next-line opencut/prefer-object-params -- Preserve the native Error(message) constructor convention.
	constructor(
		message: string,
		public status: number,
	) {
		super(message);
	}
}

export async function integrationRequest(
	request: Record<string, unknown> & { signal?: AbortSignal },
): Promise<unknown> {
	const { signal, ...body } = request;
	const response = await fetch(estudioPath("/api/integrations"), {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			"x-opencut-client": "integrations",
		},
		body: JSON.stringify(body),
		signal,
		cache: "no-store",
	});
	const data: unknown = await response.json().catch(() => null);
	if (!response.ok)
		throw new IntegrationApiError(
			extractApiErrorMessage(data, `HTTP ${response.status}`),
			response.status,
		);
	return data;
}

export const useIntegrationStore = create<{
	connection: Connection | null;
	settings: Settings;
	health: string;
	activity: Activity[];
	/** Time of the last successful bridge poll; proves this tab can execute tools. */
	lastPollAt: number;
	addActivity: (args: { job: BridgeJob; reply: ToolReply }) => void;
}>()((set) => ({
	connection: null,
	settings: {
		allowEdits: false,
		shareFramesWithAgents: false,
	},
	health: "",
	activity: [],
	lastPollAt: 0,
	addActivity: ({ job, reply }) =>
		set((state) => ({
			activity: [
				{
					id: job.id,
					time: new Date().toLocaleTimeString(),
					source: job.source,
					tool: job.name,
					ok: reply.ok,
					error: reply.ok ? undefined : reply.error,
				},
				...state.activity,
			].slice(0, 100),
		})),
}));

export async function updateIntegrationSettings(
	config: Record<string, unknown>,
) {
	const { connection } = useIntegrationStore.getState();
	if (!connection) throw new Error("Connect the editor first.");
	if (config.allowEdits === false || config.shareFramesWithAgents === false) {
		useIntegrationStore.setState((state) => ({
			settings: {
				...state.settings,
				...(config.shareFramesWithAgents === false
					? { shareFramesWithAgents: false }
					: {}),
				...(config.allowEdits === false ? { allowEdits: false } : {}),
			},
		}));
	}
	const settings = settingsSchema.parse(
		await integrationRequest({
			action: "configure",
			...connection,
			config,
		}),
	);
	if (
		useIntegrationStore.getState().connection?.sessionId ===
		connection.sessionId
	)
		useIntegrationStore.setState({ settings });
}
