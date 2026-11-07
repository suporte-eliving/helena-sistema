import "server-only";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import path from "node:path";
import {
	listKnownOrgIds,
	readSettings,
	readWorkspace,
	saveSettings,
	vault,
} from "@/operations/store.mjs";
import {
	currentOrgId,
	enterEstudioContext,
	normalizeOrgId,
	runWithEstudioContext,
	verifyMcpBridgeHeaders,
	verifyProxyHeaders,
} from "@/operations/request-context.mjs";
import { frameResultSchema } from "./vision-contract";
import { z } from "zod";
import {
	isEditingTool,
	isServerTool,
	isToolName,
	schemas,
	type ToolName,
} from "./catalog";

export type ToolReply =
	| { ok: true; data: unknown }
	| { ok: false; error: string };
export type BridgeJob = {
	id: string;
	name: ToolName;
	args: unknown;
	projectId: string;
	sceneId: string;
	expiresAt: number;
	source: "MCP";
};
type Pending = {
	job: BridgeJob;
	delivered: boolean;
	finish: (reply: ToolReply) => void;
};
type Session = {
	id: string;
	orgId: string;
	controlToken: string;
	mcpToken: string;
	projectId: string;
	sceneId: string;
	lastSeen: number;
	// Last poll sent while the editor tab had keyboard focus; picks the MCP target.
	lastFocused?: number;
	// Background queue frames. Without an edit request they are never the MCP
	// target while an editor opened by a person is connected.
	automated?: boolean;
	// This tab holds an edit request handed to the agent: the MCP client is sent
	// here first, whatever other editor tabs are open.
	awaitingAgent?: boolean;
	allowEdits: boolean;
	shareFramesWithAgents: boolean;
	sharedRevision?: number;
	pending: Map<string, Pending>;
	recent: Map<string, Promise<ToolReply>>;
};

// Editor sessions are process-local; shared credentials live in the server-side vault.
// A local, single-process Next server is required; this is not a hosted/serverless bridge.
const globalState = globalThis as typeof globalThis & {
	__openCutIntegrationsV1?: Map<string, Session>;
};
const sessions = (globalState.__openCutIntegrationsV1 ??= new Map<
	string,
	Session
>());
// Tool execution (notably frame inspection) may take
// longer than one poll window. The browser also sends a dedicated heartbeat.
const MAX_IDLE_MS = 120_000;
// Editors poll every 750 ms and heartbeat every 10 s; beyond this a session is likely orphaned.
const RESPONSIVE_MS = 15_000;
export const sessionCredentials = z.object({
	sessionId: z.string().uuid(),
	controlToken: z.string().length(64),
});

export class IntegrationError extends Error {
	// eslint-disable-next-line opencut/prefer-object-params -- Preserve the native Error(message) constructor convention.
	constructor(
		message: string,
		public status = 400,
	) {
		super(message);
	}
}

function secretEqual({ a, b }: { a: string; b: string }) {
	const left = Buffer.from(a);
	const right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
}

function resolveOrgFromMcpToken(request: Request): string {
	const token =
		request.headers
			.get("authorization")
			?.replace(/^Bearer\s+/i, "")
			.trim() ?? "";
	if (!/^[\da-f]{64}$/i.test(token)) return "";
	const liveSession = [...sessions.values()].find((item) =>
		secretEqual({ a: token, b: item.mcpToken }),
	);
	if (liveSession) return liveSession.orgId;
	for (const candidateOrg of listKnownOrgIds()) {
		const shared = runWithEstudioContext(
			{ orgId: candidateOrg, viaProxy: false },
			() => vault().mcpToken,
		);
		if (shared && secretEqual({ a: token, b: shared })) {
			return candidateOrg;
		}
	}
	return "";
}

export function requireLocalRequest({
	request,
	browser,
}: {
	request: Request;
	browser: boolean;
}) {
	const proxyVerdict = verifyProxyHeaders(request.headers);
	if (proxyVerdict) {
		if (!proxyVerdict.ok) {
			throw new IntegrationError("Acesso de proxy não autorizado.", 403);
		}
		if (
			browser &&
			request.headers.get("x-opencut-client") !== "integrations"
		) {
			throw new IntegrationError(
				"Abra esta área dentro do Estúdio autenticado.",
				403,
			);
		}
		enterEstudioContext(proxyVerdict.context);
		return;
	}

	const mcpRequest =
		!browser &&
		request.method === "POST" &&
		new URL(request.url).pathname.replace(/\/$/, "").endsWith("/api/integrations/mcp");
	const requireProxy = process.env.ESTUDIO_REQUIRE_PROXY_SIG === "1";
	if (mcpRequest) {
		const mcpBridgeVerdict = verifyMcpBridgeHeaders(request.headers);
		if (mcpBridgeVerdict) {
			if (!mcpBridgeVerdict.ok) {
				throw new IntegrationError("Ponte MCP não autorizada.", 403);
			}
			const explicitOrg = normalizeOrgId(
				request.headers.get("x-estudio-org-id") || "",
			);
			const requestedProjectId =
				request.headers.get("x-ai-project")?.trim() ?? "";
			const projectOrgFallback = (() => {
				if (!requestedProjectId) return "";
				const matchingOrgs = [
					...new Set(
						[...sessions.values()]
							.filter((s) => s.projectId === requestedProjectId)
							.map((s) => s.orgId),
					),
				];
				return matchingOrgs.length === 1 ? (matchingOrgs[0] ?? "") : "";
			})();
			const bridgedOrg =
				explicitOrg || resolveOrgFromMcpToken(request) || projectOrgFallback;
			if (requireProxy && !bridgedOrg)
				throw new IntegrationError("Token MCP inválido.", 401);
			enterEstudioContext({ orgId: bridgedOrg, viaProxy: true });
			return;
		}
	}
	if (requireProxy && !mcpRequest)
		throw new IntegrationError("Acesso de proxy não autorizado.", 403);

	const host = request.headers.get("host");
	// Next may normalize request.url to localhost even when the browser uses 127.0.0.1.
	// Validate the actual Host header to prevent DNS rebinding, then bind Origin to it.
	const url = new URL(`${new URL(request.url).protocol}//${host || "invalid"}`);
	if (
		!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
		host !== url.host
	)
		throw new IntegrationError(
			"Integrations are available on localhost only.",
			403,
		);
	const origin = request.headers.get("origin");
	if (origin && origin !== url.origin)
		throw new IntegrationError("Cross-origin requests are not allowed.", 403);
	if (
		browser &&
		(origin !== url.origin ||
			request.headers.get("x-opencut-client") !== "integrations")
	)
		throw new IntegrationError(
			"Open the Integrations tab in this local editor.",
			403,
		);
	if (request.headers.get("sec-fetch-site") === "cross-site")
		throw new IntegrationError("Cross-site requests are not allowed.", 403);

	const explicitOrg = normalizeOrgId(
		request.headers.get("x-estudio-org-id") || "",
	);
	const localOrg =
		explicitOrg || (!browser ? resolveOrgFromMcpToken(request) : "");
	// The local CLI still uses the MCP route, which validates its bearer for this org.
	if (requireProxy && !localOrg)
		throw new IntegrationError("Token MCP inválido.", 401);
	enterEstudioContext({ orgId: localOrg, viaProxy: false });
}

const MAX_REQUEST_BODY_BYTES = 524_288;

export async function readBody(request: Request) {
	if (!request.headers.get("content-type")?.startsWith("application/json"))
		throw new IntegrationError("JSON is required.", 415);
	if (Number(request.headers.get("content-length") ?? 0) > MAX_REQUEST_BODY_BYTES)
		throw new IntegrationError("Request too large.", 413);
	const reader = request.body?.getReader();
	if (!reader) throw new IntegrationError("Missing request body.");
	const chunks: Uint8Array[] = [];
	let length = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		length += value.byteLength;
		if (length > MAX_REQUEST_BODY_BYTES) {
			await reader.cancel();
			throw new IntegrationError("Request too large.", 413);
		}
		chunks.push(value);
	}
	try {
		return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
	} catch {
		throw new IntegrationError("Invalid JSON.");
	}
}

function close(session: Session) {
	session.shareFramesWithAgents = false;
	session.allowEdits = false;
	for (const pending of session.pending.values())
		pending.finish({ ok: false, error: "Integration session disconnected." });
	sessions.delete(session.id);
}

function prune() {
	for (const session of sessions.values()) {
		if (Date.now() - session.lastSeen > MAX_IDLE_MS) close(session);
		else syncShared(session);
	}
}

function syncShared(session: Session) {
	runWithEstudioContext({ orgId: session.orgId }, () => {
		const shared = readSettings();
		if (session.sharedRevision === shared.revision) return;
		configure({
			session,
			persist: false,
			input: {
				allowEdits: shared.allowEdits,
				shareFramesWithAgents: shared.shareFramesWithAgents,
			},
		});
		session.sharedRevision = shared.revision;
	});
}

export function connect({
	projectId,
	sceneId,
	automated = false,
}: {
	projectId: string;
	sceneId: string;
	automated?: boolean;
}) {
	prune();
	const orgId = currentOrgId();
	const orgSessions = [...sessions.values()].filter((s) => s.orgId === orgId);
	if (orgSessions.length >= 10)
		throw new IntegrationError(
			"Too many editor sessions. Disconnect an unused session.",
			429,
		);
	const session: Session = {
		id: randomUUID(),
		orgId,
		controlToken: randomBytes(32).toString("hex"),
		mcpToken: randomBytes(32).toString("hex"),
		projectId,
		sceneId,
		automated,
		lastSeen: Date.now(),
		allowEdits: false,
		shareFramesWithAgents: false,
		pending: new Map(),
		recent: new Map(),
	};
	sessions.set(session.id, session);
	syncShared(session);
	const script = path.resolve(
		process.cwd(),
		process.cwd().replaceAll("\\", "/").endsWith("/apps/web")
			? "../../scripts/opencut-mcp.mjs"
			: "scripts/opencut-mcp.mjs",
	);
	return {
		sessionId: session.id,
		controlToken: session.controlToken,
		mcpToken: session.mcpToken,
		nodePath: process.execPath,
		scriptPath: script,
		...status(session),
	};
}

export function getSession(input: unknown) {
	prune();
	const { sessionId, controlToken } = sessionCredentials.parse(input);
	const session = sessions.get(sessionId);
	const orgId = currentOrgId();
	if (
		!session ||
		session.orgId !== orgId ||
		!secretEqual({ a: controlToken, b: session.controlToken })
	)
		throw new IntegrationError(
			"Session expired. Reconnect in Integrations.",
			401,
		);
	return session;
}

function findBridgedProjectSession(request: Request): Session | undefined {
	const bridgeVerdict = verifyMcpBridgeHeaders(request.headers);
	if (!bridgeVerdict?.ok) return undefined;
	const requestedProjectId = request.headers.get("x-ai-project")?.trim() ?? "";
	if (!requestedProjectId) return undefined;
	const orgId = currentOrgId();
	const candidates = [...sessions.values()].filter(
		(s) =>
			s.orgId === orgId &&
			s.projectId === requestedProjectId &&
			Date.now() - s.lastSeen <= MAX_IDLE_MS,
	);
	if (!candidates.length) return undefined;
	const responsive = candidates.filter(
		(s) => Date.now() - s.lastSeen < RESPONSIVE_MS,
	);
	const pool = responsive.length ? responsive : candidates;
	const awaiting = pool.filter((s) => s.awaitingAgent);
	const best = awaiting.length ? awaiting : pool;
	return best.sort((a, b) => b.lastSeen - a.lastSeen)[0];
}

/** Accepts the shared MCP token or a live session token (tool listing needs no editor). */
export function assertMcpToken(request: Request) {
	const token =
		request.headers
			.get("authorization")
			?.replace(/^Bearer\s+/i, "")
			.trim() ?? "";
	const orgId = currentOrgId();
	const sharedToken = vault().mcpToken;
	if (sharedToken && secretEqual({ a: token, b: sharedToken })) return;
	if (
		[...sessions.values()].some(
			(item) =>
				item.orgId === orgId && secretEqual({ a: token, b: item.mcpToken }),
		)
	)
		return;
	if (findBridgedProjectSession(request)) return;
	throw new IntegrationError(
		"Invalid or expired MCP token. Reconnect in Integrations.",
		401,
	);
}

export function getMcpSession(request: Request) {
	prune();
	const token =
		request.headers
			.get("authorization")
			?.replace(/^Bearer\s+/i, "")
			.trim() ?? "";
	const orgId = currentOrgId();
	const sharedToken = vault().mcpToken;
	if (sharedToken && secretEqual({ a: token, b: sharedToken })) {
		const projectId = request.headers.get("x-ai-project");
		const live = [...sessions.values()].filter(
			(item) =>
				item.orgId === orgId && (!projectId || item.projectId === projectId),
		);
		if (!live.length)
			throw new IntegrationError(
				projectId
					? `O projeto ${projectId} não está aberto no editor.`
					: "Abra um projeto no editor e ative a conexão automática em Configurações.",
				409,
			);
		// A reloaded tab leaves its old session behind until it idles out; prefer
		// sessions that are still polling.
		const responsive = live.filter(
			(item) => Date.now() - item.lastSeen < RESPONSIVE_MS,
		);
		const reachable = responsive.length ? responsive : live;
		const awaiting = reachable.filter((item) => item.awaitingAgent);
		const interactive = reachable.filter((item) => !item.automated);
		const pool = awaiting.length
			? awaiting
			: interactive.length
				? interactive
				: reachable;
		if (pool.length === 1) return pool[0];
		// Several editor tabs: follow the one the user interacted with last.
		const focused = pool
			.filter((item) => item.lastFocused)
			.sort((a, b) => (b.lastFocused ?? 0) - (a.lastFocused ?? 0))[0];
		if (focused) return focused;
		const projects = [...new Set(pool.map((item) => item.projectId))];
		if (projects.length === 1)
			return pool.sort((a, b) => b.lastSeen - a.lastSeen)[0];
		throw new IntegrationError(
			`Há ${pool.length} editores conectados e nenhum recebeu foco ainda. Clique na aba do editor que deseja usar ou defina OPENCUT_PROJECT_ID (${projects.join(", ")}).`,
			409,
		);
	}
	let session = [...sessions.values()].find((item) =>
		secretEqual({ a: token, b: item.mcpToken }),
	);
	if (!session || Date.now() - session.lastSeen >= RESPONSIVE_MS) {
		const bridged = findBridgedProjectSession(request);
		if (bridged && (!session || bridged.lastSeen > session.lastSeen)) {
			session = bridged;
		}
	}
	if (!session)
		throw new IntegrationError(
			"Invalid or expired MCP token. Reconnect in Integrations.",
			401,
		);
	enterEstudioContext({
		orgId: session.orgId,
		viaProxy: Boolean(verifyMcpBridgeHeaders(request.headers)?.ok),
	});
	return session;
}

export function status(session: Session) {
	return {
		allowEdits: session.allowEdits,
		shareFramesWithAgents: session.shareFramesWithAgents === true,
	};
}

export function configure({
	session,
	input,
	persist = true,
}: {
	session: Session;
	input: unknown;
	persist?: boolean;
}) {
	const value = z
		.strictObject({
			allowEdits: z.boolean().optional(),
			shareFramesWithAgents: z.boolean().optional(),
		})
		.parse(input);
	if (persist) {
		saveSettings({
			...readSettings(),
			...value,
			revision: readSettings().revision + 1,
		});
		session.sharedRevision = readSettings().revision;
	}
	if (value.allowEdits !== undefined) session.allowEdits = value.allowEdits;
	if (value.shareFramesWithAgents !== undefined)
		session.shareFramesWithAgents = value.shareFramesWithAgents;
	// Revocation cancels work that has not executed.
	for (const pending of session.pending.values()) {
		if (
			(!session.allowEdits && isEditingTool(pending.job.name)) ||
			(!session.shareFramesWithAgents && pending.job.name === "inspect_frames")
		)
			pending.finish({
				ok: false,
				error: "Permission revoked in Integrations.",
			});
	}
	return status(session);
}

export function disconnect(session: Session) {
	close(session);
}

export function poll({
	session,
	projectId,
	sceneId,
	focused = false,
	awaitingAgent = false,
}: {
	session: Session;
	projectId: string;
	sceneId: string;
	focused?: boolean;
	awaitingAgent?: boolean;
}) {
	if (projectId !== session.projectId) {
		close(session);
		throw new IntegrationError("The project changed. Reconnect.", 409);
	}
	session.lastSeen = Date.now();
	if (focused) session.lastFocused = session.lastSeen;
	session.awaitingAgent = awaitingAgent;
	if (sceneId !== session.sceneId) {
		for (const pending of session.pending.values())
			pending.finish({
				ok: false,
				error: "Scene changed; command cancelled. Read state again.",
			});
	}
	session.sceneId = sceneId;
	const all = [...session.pending.values()];
	// Only one in-flight command; never redeliver a mutation after a lost response.
	const next = all.some((item) => item.delivered)
		? undefined
		: all.find((item) => !item.delivered);
	if (next) next.delivered = true;
	return { job: next?.job ?? null, ...status(session) };
}

export function heartbeat(session: Session) {
	session.lastSeen = Date.now();
	syncShared(session);
	return { ok: true };
}

export function complete({
	session,
	id,
	reply,
}: {
	session: Session;
	id: string;
	reply: ToolReply;
}) {
	const pending = session.pending.get(id);
	if (pending?.job.name === "inspect_frames" && reply.ok) {
		if (!session.shareFramesWithAgents)
			reply = { ok: false, error: "Frame sharing permission revoked." };
		else {
			const parsed = frameResultSchema.safeParse(reply.data);
			reply =
				parsed.success &&
				parsed.data.projectId === session.projectId &&
				parsed.data.sceneId === session.sceneId
					? { ok: true, data: parsed.data }
					: { ok: false, error: "Invalid frame capture result." };
		}
	}
	if (pending?.delivered) pending.finish(reply);
	return { accepted: Boolean(pending?.delivered) };
}

type WorkspaceAsset = {
	id: string;
	name: string;
	kind: string;
	bytes: number;
	createdAt: string;
	media?: Record<string, unknown>;
	file: string;
};

async function serverTool({
	name,
	args,
}: {
	name: ToolName;
	args: unknown;
}): Promise<ToolReply> {
	if (name === "get_editing_guide") {
		const { editingGuideForAgent } = await import(
			"@/operations/editing-guide.mjs"
		);
		return { ok: true, data: editingGuideForAgent() };
	}
	if (name === "list_workspace_assets") {
		const { query = "", kind = "source" } =
			schemas.list_workspace_assets.parse(args);
		const needle = query.toLocaleLowerCase();
		const assets = (readWorkspace().assets as WorkspaceAsset[])
			.filter(
				(asset) =>
					asset.kind === kind &&
					asset.name.toLocaleLowerCase().includes(needle),
			)
			.reverse()
			.slice(0, 50)
			.map(({ id, name, bytes, createdAt, media, file }) => ({
				id,
				name,
				bytes,
				createdAt,
				media,
				// Finished exports are deliverables; say where the MP4 was saved.
				...(kind === "export" ? { file } : {}),
			}));
		return { ok: true, data: { assets } };
	}
	if (
		name === "list_social_accounts" ||
		name === "publish_social_post" ||
		name === "list_social_publications"
	) {
		try {
			const social = await import("@/operations/picsart-social.mjs");
			if (name === "list_social_accounts") {
				const parsed = schemas.list_social_accounts.parse(args);
				const data = await social.getPicsartSocialStatus({
					force: parsed.force === true,
				});
				return { ok: true, data };
			}
			if (name === "publish_social_post") {
				const parsed = schemas.publish_social_post.parse(args);
				const data = await social.publishPicsartSocial({
					assetId: parsed.assetId,
					caption: parsed.caption ?? "",
					captionsByPlatform: parsed.captionsByPlatform ?? {},
					targets: parsed.targets,
					scheduledFor: parsed.scheduledFor ?? "",
					timezone: parsed.timezone ?? "",
				});
				return { ok: true, data };
			}
			const parsed = schemas.list_social_publications.parse(args);
			const data = await social.listPicsartSocialPublications({
				limit: parsed.limit ?? 30,
				refreshPending: parsed.refreshPending === true,
			});
			return { ok: true, data };
		} catch (error) {
			return {
				ok: false,
				error:
					error instanceof Error
						? error.message
						: "Falha na operação de publicação social.",
			};
		}
	}
	return remotionJobTool({
		name,
		jobId: z.object({ jobId: z.string() }).parse(args).jobId,
	});
}

async function remotionJobTool({
	name,
	jobId,
}: {
	name: ToolName;
	jobId: string;
}): Promise<ToolReply> {
	if (process.env.AI_EDITA_LOCAL_MODE !== "1")
		return { ok: false, error: "Renderização Remotion local indisponível." };
	const jobs = await import("@/operations/remotion-jobs.mjs");
	try {
		if (name === "cancel_remotion_render")
			return { ok: true, data: jobs.cancelRemotionJob(jobId) };
		const job = jobs.getRemotionJob(jobId);
		if (!job) return { ok: false, error: "Renderização Remotion não encontrada." };
		return {
			ok: true,
			data: {
				...job,
				outputPath:
					job.status === "succeeded" ? jobs.remotionOutputPath(jobId) : null,
			},
		};
	} catch (error) {
		return {
			ok: false,
			error: error instanceof Error ? error.message : "Remotion job failed.",
		};
	}
}

/** Server-only tools (renders, workspace assets) need no editor tab. */
export function dispatchServerTool({ name, args }: { name: string; args: unknown }) {
	if (!isToolName(name) || !isServerTool(name)) return null;
	return serverTool({ name, args: schemas[name].parse(args) });
}

export function dispatch({
	session,
	name,
	args,
	requestId,
}: {
	session: Session;
	name: string;
	args: unknown;
	requestId: string;
}): Promise<ToolReply> {
	if (!isToolName(name)) throw new IntegrationError("Unknown editor tool.");
	const parsed = schemas[name].parse(args);
	if (isServerTool(name)) return serverTool({ name, args: parsed });
	if (!sessions.has(session.id) || Date.now() - session.lastSeen > MAX_IDLE_MS)
		throw new IntegrationError(
			"The editor is offline. Keep its browser tab open.",
			409,
		);
	runWithEstudioContext({ orgId: session.orgId }, () => {
		const shared = readSettings();
		session.allowEdits = Boolean(shared.allowEdits);
		session.shareFramesWithAgents = Boolean(shared.shareFramesWithAgents);
		session.sharedRevision = shared.revision;
	});
	if (isEditingTool(name) && !session.allowEdits)
		throw new IntegrationError(
			"Editing is disabled. Enable it in Integrations.",
			403,
		);
	if (name === "inspect_frames" && !session.shareFramesWithAgents)
		throw new IntegrationError(
			"Autorize envio de imagens em Integrações / Allow frame sharing in Integrations.",
			403,
		);
	const existing = session.recent.get(requestId);
	if (existing) return existing;
	if (session.pending.size >= 16)
		throw new IntegrationError("Too many queued commands.", 429);
	const jobTimeoutMs = [
		"add_custom_scene",
		"add_template_scene",
		"add_scene",
		"place_behind_speaker",
		"add_emphasis_zoom",
	].includes(name)
		? 125_000
		: 65_000;
	const promise = new Promise<ToolReply>((resolve) => {
		const id = randomUUID();
		const timeout = setTimeout(
			() =>
				finish({
					ok: false,
					error:
						"Editor timed out. Check the activity log/state before retrying; a delivered command may have executed.",
				}),
			jobTimeoutMs,
		);
		const finish = (reply: ToolReply) => {
			clearTimeout(timeout);
			session.pending.delete(id);
			resolve(reply);
		};
		session.pending.set(id, {
			job: {
				id,
				name,
				args: parsed,
				projectId: session.projectId,
				sceneId: session.sceneId,
				expiresAt: Date.now() + jobTimeoutMs,
				source: "MCP",
			},
			delivered: false,
			finish,
		});
	});
	session.recent.set(requestId, promise);
	if (session.recent.size > 200)
		session.recent.delete(session.recent.keys().next().value!);
	return promise;
}

export function describeZodError(error: z.ZodError) {
	return error.issues
		.slice(0, 8)
		.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
		.join("; ")
		.slice(0, 1200);
}

export function errorResponse(error: unknown) {
	const status =
		error instanceof IntegrationError
			? error.status
			: error instanceof z.ZodError
				? 400
				: 500;
	const message =
		error instanceof IntegrationError
			? error.message
			: error instanceof z.ZodError
				? `Invalid integration request or tool arguments: ${describeZodError(error)}`
				: "Integration request failed. Check the local server connection and try again.";
	return Response.json(
		{ error: message },
		{ status, headers: { "Cache-Control": "no-store" } },
	);
}
