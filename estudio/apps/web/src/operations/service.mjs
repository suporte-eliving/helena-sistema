import fs from "node:fs";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { z } from "zod";
import {
	readWorkspace,
	changeWorkspace,
	dataRoot,
	readSettings,
	saveSettings,
	vault,
	saveVault,
	publicSettings,
	deleteInsights,
} from "./store.mjs";
import {
	verifyAccount,
	instagramInsights,
	accountClient,
} from "./instagram.mjs";
import { probeMedia } from "./probe.mjs";
import { startMediaHost } from "./media-host.mjs";
import { proposalStates, rules, transition } from "./policy.mjs";
import {
	dispatchLocalVpsAgent,
	cancelLocalVpsAgentRun,
	notifyCrmCancelEditorAgent,
} from "./local-agent-runner.mjs";
import {
	hermesPicsartTick,
	cancelHermesPicsartRun,
} from "./hermes-picsart-runner.mjs";
import { currentEstudioContext, currentOrgId } from "./request-context.mjs";
import { EDITING_LEASE_MS } from "./editor-liveness.mjs";
import { clearHermesResult, readHermesResult } from "./hermes-recovery.mjs";
import { getDocument } from "./sqlite-store.mjs";
export { EDITING_LEASE_MS } from "./editor-liveness.mjs";
import { MAX_EDIT_BRIEF_CHARS, MAX_EDIT_DIRECTION_CHARS } from "./edit-brief.mjs";
const id = z
	.string()
	.min(1)
	.max(100)
	.regex(/^[a-zA-Z0-9_-]+$/);
const now = () => new Date().toISOString();
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const brandAssetUrl = z.preprocess(
	(raw) => {
		if (typeof raw !== "string") return raw;
		const trimmed = raw.trim();
		if (
			trimmed.startsWith("/api/v1/estudio/ui/api/workspace/branding?") ||
			trimmed.startsWith("/api/v1/estudio/ui/branding/")
		) {
			return trimmed.slice("/api/v1/estudio/ui".length);
		}
		return trimmed;
	},
	z.union([
		z.literal(""),
		z
			.string()
			.max(500)
			.refine(
				(value) =>
					/^\/(api\/workspace\/branding\?kind=(logoLight|logoDark|appIcon)&v=\d+|branding\/[a-zA-Z0-9._/-]+)$/.test(
						value,
					) || /^https:\/\/[^\s"'<>]+$/.test(value),
				{ message: "URL de marca inválida." },
			),
	]),
);
const appearanceSettings = z
	.object({
		productName: z.string().trim().min(1).max(60),
		logoLight: brandAssetUrl,
		logoDark: brandAssetUrl,
		appIcon: brandAssetUrl,
		primaryColor: hexColor,
		accentColor: hexColor,
		gradientStyle: z.enum(["solid", "soft", "rich", "custom"]),
		customGradientColors: z.tuple([hexColor, hexColor, hexColor]),
		borderRadius: z.number().int().min(0).max(24),
		defaultTheme: z.enum(["light", "dark", "system"]),
		fontFamily: z
			.string()
			.trim()
			.min(1)
			.max(80)
			.regex(/^[\p{L}\p{N} .,'-]+$/u),
		customFontUrl: z.union([
			z.literal(""),
			z
				.url()
				.max(500)
				.refine(
					(value) => value.startsWith("https://fonts.googleapis.com/css"),
					{
						message: "Use uma URL CSS do Google Fonts.",
					},
				),
		]),
		baseFontSize: z.number().int().min(13).max(20),
	})
	.strict();
export const publicationItem = z.object({
	assetId: id,
	accountId: id,
	caption: z.string().max(2200),
	publishAt: z.string().datetime({ offset: true }),
});
const PROPOSAL_TTL_MS = 30 * 60_000;

function expirePendingProposalsInState(state, timestamp) {
	let expired = 0;
	for (const proposal of state.proposals) {
		if (
			rules().proposal_expired(
				proposalStates.indexOf(proposal.status),
				Date.parse(proposal.createdAt),
				timestamp,
				PROPOSAL_TTL_MS,
			)
		) {
			proposal.status = "expired";
			expired++;
		}
	}
	return expired;
}

export function expirePublicationProposals(timestamp = Date.now()) {
	const state = readWorkspace();
	if (
		!state.proposals.some((proposal) =>
			rules().proposal_expired(
				proposalStates.indexOf(proposal.status),
				Date.parse(proposal.createdAt),
				timestamp,
				PROPOSAL_TTL_MS,
			),
		)
	)
		return 0;
	return changeWorkspace((current) =>
		expirePendingProposalsInState(current, timestamp),
	);
}
function isPrivateOrLoopbackHost(rawHost) {
	const host = String(rawHost || "")
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, "");
	if (!host) return true;
	if (
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host.endsWith(".local") ||
		host.endsWith(".internal") ||
		host === "0.0.0.0" ||
		host === "::1" ||
		host === "::" ||
		host.startsWith("::ffff:127.") ||
		host.startsWith("::ffff:10.") ||
		host.startsWith("::ffff:192.168.") ||
		host.startsWith("::ffff:169.254.") ||
		/^f[cd][0-9a-f]{2}:/i.test(host) ||
		/^fe[89ab][0-9a-f]:/i.test(host)
	) {
		return true;
	}
	if (
		host.startsWith("127.") ||
		host.startsWith("10.") ||
		host.startsWith("192.168.") ||
		host.startsWith("169.254.")
	) {
		return true;
	}
	const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	if (octets) {
		const a = Number(octets[1]);
		const b = Number(octets[2]);
		if (a === 0 || (a === 172 && b >= 16 && b <= 31)) return true;
		if (a === 100 && b >= 64 && b <= 127) return true;
	}
	return false;
}

function assertSafePublicHttpsEndpoint(rawUrl, fieldLabel) {
	const trimmed = String(rawUrl || "").trim();
	if (!trimmed) return "";
	let parsed;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error(`${fieldLabel} inválido.`);
	}
	if (parsed.protocol !== "https:") {
		throw new Error(`${fieldLabel} deve começar com https://.`);
	}
	if (isPrivateOrLoopbackHost(parsed.hostname)) {
		throw new Error(
			`${fieldLabel} não pode apontar para endereço local ou rede interna.`,
		);
	}
	return trimmed;
}

export function configureShared(input) {
	const parsed = z
		.object({
			allowEdits: z.boolean().optional(),
			shareFramesWithAgents: z.boolean().optional(),
			autoConnect: z.boolean().optional(),
			schedulerEnabled: z.boolean().optional(),
			timeZone: z.string().max(80).optional(),
			dailyLimit: z.number().int().min(1).max(25).optional(),
			postingSlots: z
				.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/))
				.min(1)
				.max(25)
				.optional(),
			exportFolder: z.string().max(1000).optional(),
			apiVersion: z
				.string()
				.regex(/^v\d+\.\d+$/)
				.optional(),
			cloudflaredPath: z.string().max(1000).optional(),
			defaultEditEngine: z.enum(["local_vps", "hermes_picsart"]).optional(),
			localVpsAutoDispatch: z.boolean().optional(),
			localVpsProvider: z.enum(["claude", "openai"]).optional(),
			hermesEnabled: z.boolean().optional(),
			hermesEndpointUrl: z.string().max(500).optional(),
			hermesCommand: z.string().max(200).optional(),
			hermesModel: z.string().max(120).optional(),
			picsartMcpUrl: z.string().max(500).optional(),
			picsartMaxCreditsPerVideo: z.number().int().min(0).max(5000).optional(),
			appearance: appearanceSettings.optional(),
		})
		.strict()
		.parse(input);
	if (Boolean(currentEstudioContext()?.viaProxy)) {
		delete parsed.cloudflaredPath;
		delete parsed.hermesCommand;
		if (parsed.hermesEndpointUrl !== undefined) {
			parsed.hermesEndpointUrl = assertSafePublicHttpsEndpoint(
				parsed.hermesEndpointUrl,
				"Endereço do Hermes",
			);
		}
		if (parsed.picsartMcpUrl !== undefined) {
			parsed.picsartMcpUrl = assertSafePublicHttpsEndpoint(
				parsed.picsartMcpUrl,
				"Endereço MCP da Picsart",
			);
		}
	}
	if (parsed.timeZone)
		new Intl.DateTimeFormat("en", { timeZone: parsed.timeZone });
	const current = readSettings();
	saveSettings({
		...current,
		...parsed,
		revision: current.revision + 1,
	});
	return publicSettings();
}
export async function saveAccount(input) {
	const args = z
		.object({
			igUserId: z.string().regex(/^\d+$/),
			accessToken: z.string().trim().min(10).max(4096),
			loginType: z.enum(["instagram", "facebook"]),
		})
		.strict()
		.parse(input);
	const accountId = "ig-" + args.igUserId,
		secrets = vault();
	secrets.accounts[accountId] = args.accessToken;
	saveVault(secrets);
	changeWorkspace((state) => {
		const current = state.accounts.find((a) => a.id === accountId);
		const account = {
			id: accountId,
			igUserId: args.igUserId,
			loginType: args.loginType,
			username: current?.username || "Nova conta",
			status: "unverified",
		};
		if (current) Object.assign(current, account);
		else state.accounts.push(account);
	});
	deleteInsights(accountId);
	await verifyAccount(accountId);
	return { accountId };
}

export function removeAccount(input) {
	const rawId =
		typeof input === "object" && input !== null ? input.accountId : input;
	const accountId = z
		.string()
		.regex(/^ig-\d+$/)
		.parse(rawId);
	const secrets = vault();
	if (secrets.accounts && accountId in secrets.accounts) {
		delete secrets.accounts[accountId];
		saveVault(secrets);
	}
	deleteInsights(accountId);
	return changeWorkspace((state) => {
		const index = state.accounts.findIndex((a) => a.id === accountId);
		if (index === -1) throw new Error("Conta do Instagram não encontrada.");
		state.accounts.splice(index, 1);
		for (const job of state.publications) {
			if (job.accountId === accountId && job.status === "scheduled") {
				job.status = "cancelled";
			}
		}
		return { ok: true, accountId };
	});
}
const HERMES_EDITING_LEASE_MS = 20 * 60_000;
function isStaleEditingTask(candidate, timestamp) {
	if (candidate.status !== "editing") return false;
	const leaseWindow =
		candidate.engine === "hermes_picsart"
			? HERMES_EDITING_LEASE_MS
			: EDITING_LEASE_MS;
	const lastSeen = Date.parse(candidate.updatedAt);
	return !Number.isFinite(lastSeen) || timestamp - lastSeen >= leaseWindow;
}
function expireStaleEdits(state, timestamp = Date.now()) {
	const expiredIds = [];
	for (const task of state.tasks.filter((candidate) =>
		isStaleEditingTask(candidate, timestamp),
	)) {
		task.status = "failed";
		task.lease = "";
		delete task.engineRunId;
		task.updatedAt = now();
		task.message =
			task.stage === "rendering" && task.projectId && task.engine !== "hermes_picsart"
				? "A exportação foi interrompida. Abra a timeline salva ou escolha Exportar novamente."
				: "A janela de edição foi interrompida. O projeto parcial foi preservado.";
		expiredIds.push(task.id);
	}
	return expiredIds;
}
export function expireStaleEditsNow(timestamp = Date.now()) {
	const preview = readWorkspace();
	if (
		!Array.isArray(preview.tasks) ||
		!preview.tasks.some((candidate) => isStaleEditingTask(candidate, timestamp))
	) {
		return 0;
	}
	const orgId = currentOrgId();
	const expiredIds = changeWorkspace((state) =>
		expireStaleEdits(state, timestamp),
	);
	for (const taskId of expiredIds) {
		cancelLocalVpsAgentRun(orgId, taskId);
		void notifyCrmCancelEditorAgent(orgId, taskId);
	}
	return expiredIds.length;
}
const noVoiceModeSchema = z.enum(["auto", "music_sync", "sound_bed"]);
const soundtrackMoodSchema = z.enum([
	"auto",
	"energia",
	"synth",
	"sobria",
	"lofi",
	"ambient",
]);
const multiClipModeSchema = z.enum(["merge", "separate"]);
const elevenLabsSchema = z.object({
	enabled: z.boolean(),
	voiceId: z.string().max(200).optional(),
	voiceName: z.string().max(200).optional(),
	modelId: z.string().max(200).optional(),
	mode: z.enum(["auto", "script"]).optional(),
	scriptText: z.string().max(4000).optional(),
	withMusic: z.boolean().optional(),
});
export function activeAssetIds(state, exceptTaskId = "") {
	const busy = new Set();
	for (const t of state.tasks || []) {
		if (exceptTaskId && t.id === exceptTaskId) continue;
		if (!["queued", "editing"].includes(t.status)) continue;
		if (t.assetId) busy.add(t.assetId);
		if (t.layout?.assetId) busy.add(t.layout.assetId);
		if (Array.isArray(t.sourceAssetIds)) {
			for (const srcId of t.sourceAssetIds) {
				if (srcId) busy.add(srcId);
			}
		}
	}
	return busy;
}
const editItem = z
	.object({
		assetId: id,
		sourceAssetIds: z.array(id).min(1).max(30).optional(),
		multiClipMode: multiClipModeSchema.optional(),
		elevenLabs: elevenLabsSchema.optional(),
		prompt: z.string().min(5).max(MAX_EDIT_BRIEF_CHARS).refine((value) => value.trim().length >= 5),
		mode: z.enum(["template", "presets", "prompt"]),
		templateId: z
			.string()
			.regex(/^[a-z0-9][a-z0-9-]{2,99}$/)
			.optional(),
		templateName: z.string().trim().max(80).optional(),
		direction: z.string().max(MAX_EDIT_DIRECTION_CHARS).optional(),
		engine: z.enum(["local_vps", "hermes_picsart"]).optional(),
		providerChoice: z.enum(["claude", "openai"]).optional(),
		maxCredits: z.number().int().min(0).max(5000).optional(),
		noVoiceMode: noVoiceModeSchema.optional(),
		soundtrackMood: soundtrackMoodSchema.optional(),
		// Split screen: the support source plus the choices made in the wizard.
		// Everything past id/assetId is optional so older tasks still run.
		layout: z
			.object({
				id: z.string().regex(/^[a-z0-9][a-z0-9-]{2,49}$/),
				assetId: id,
				canvas: z.enum(["9:16", "4:5", "1:1"]).optional(),
				swapped: z.boolean().optional(),
				audio: z.enum(["main", "main-support", "both", "none"]).optional(),
				divider: z.enum(["none", "line", "shadow"]).optional(),
				repeatSupport: z.boolean().optional(),
			})
			.strict()
			.optional(),
	})
	.strict();
// Legacy shape: one prompt for every asset. Guided shape: one item per video, so a
// batch can mix templates and directions, plus batch-wide auto-render.
const editTasksInput = z.union([
	z
		.object({
			assetIds: z.array(id).min(1).max(30),
			prompt: z.string().min(5).max(MAX_EDIT_BRIEF_CHARS).refine((value) => value.trim().length >= 5),
		})
		.strict()
		.transform(({ assetIds, prompt }) => ({
			items: assetIds.map((assetId) => ({ assetId, prompt, mode: "prompt" })),
			autoRender: true,
			batchTitle: "",
			openInEditor: false,
			engine: undefined,
			providerChoice: undefined,
			maxCredits: undefined,
			noVoiceMode: undefined,
			soundtrackMood: undefined,
			multiClipMode: undefined,
			elevenLabs: undefined,
		})),
	z
		.object({
			items: z.array(editItem).min(1).max(30),
			autoRender: z.boolean(),
			batchTitle: z.string().trim().max(120).default(""),
			// One video without auto-render is edited live in the Editor tab that
			// submitted it; background queues leave it alone while that tab starts.
			openInEditor: z.boolean().default(false),
			engine: z.enum(["local_vps", "hermes_picsart"]).optional(),
			providerChoice: z.enum(["claude", "openai"]).optional(),
			maxCredits: z.number().int().min(0).max(5000).optional(),
			noVoiceMode: noVoiceModeSchema.optional(),
			soundtrackMood: soundtrackMoodSchema.optional(),
			multiClipMode: multiClipModeSchema.optional(),
			elevenLabs: elevenLabsSchema.optional(),
		})
		.strict()
		.refine((value) => !value.openInEditor || value.items.length === 1, {
			message: "Somente um vídeo pode ser editado ao vivo no Editor.",
		}),
]);
export function createEditTasks(input) {
	const parsed = editTasksInput.parse(input);
	const normalizedItems = parsed.items.map((rawItem) => {
		const dedupedSources =
			Array.isArray(rawItem.sourceAssetIds) && rawItem.sourceAssetIds.length > 0
				? [...new Set(rawItem.sourceAssetIds)]
				: [rawItem.assetId];
		const primaryAssetId =
			dedupedSources.length >= 2
				? dedupedSources[0]
				: rawItem.assetId || dedupedSources[0];
		const effectiveSourceIds = dedupedSources.includes(primaryAssetId)
			? dedupedSources
			: [primaryAssetId, ...dedupedSources];
		return {
			...rawItem,
			assetId: primaryAssetId,
			sourceAssetIds: effectiveSourceIds,
		};
	});
	const args = {
		...parsed,
		items: normalizedItems,
		// Every source in the batch, including multi-clip sources and split screen:
		// each one still has to exist, be a source and be free.
		assetIds: [
			...normalizedItems.flatMap((item) => item.sourceAssetIds),
			...normalizedItems.flatMap((item) =>
				item.layout ? [item.layout.assetId] : [],
			),
		],
	};
	if (!readSettings().allowEdits)
		throw new Error(
			"Ative a permissão de edição em Configurações → Integrações.",
		);
	return changeWorkspace((state) => {
		expireStaleEdits(state);
		const currentOrg = currentOrgId();
		const uniqueAssetIds = [...new Set(args.assetIds)];
		const assets = uniqueAssetIds.map((assetId) =>
			state.assets.find((a) => a.id === assetId),
		);
		if (
			assets.some(
				(a) =>
					!a ||
					a.kind !== "source" ||
					(a.orgId && currentOrg && a.orgId !== currentOrg) ||
					(a.organizationId && currentOrg && a.organizationId !== currentOrg),
			)
		)
			throw new Error("Escolha vídeos brutos enviados ao Estúdio.");
		const busy = activeAssetIds(state);
		if (uniqueAssetIds.some((assetId) => busy.has(assetId)))
			throw new Error("Já existe edição em andamento para um desses vídeos.");
		if (uniqueAssetIds.length !== args.assetIds.length)
			throw new Error("Cada vídeo só pode aparecer uma vez no lote.");
		const settings = readSettings();
		const batchId = randomUUID();
		const tasks = args.items.map((item) => {
			const primaryAsset = state.assets.find((a) => a.id === item.assetId);
			const engine =
				item.engine ||
				args.engine ||
				settings.defaultEditEngine ||
				"local_vps";
			const providerChoice =
				item.providerChoice ||
				args.providerChoice ||
				settings.localVpsProvider ||
				"claude";
			const maxCredits =
				item.maxCredits ??
				args.maxCredits ??
				settings.picsartMaxCreditsPerVideo ??
				0;
			const noVoiceMode = item.noVoiceMode || args.noVoiceMode;
			const soundtrackMood = item.soundtrackMood || args.soundtrackMood;
			const multiClipMode = item.multiClipMode || args.multiClipMode;
			const elevenLabs = item.elevenLabs || args.elevenLabs;
			const openLive = engine === "hermes_picsart" ? false : args.openInEditor;
			return {
				id: randomUUID(),
				assetId: item.assetId,
				...(item.sourceAssetIds.length > 1 && {
					sourceAssetIds: item.sourceAssetIds,
				}),
				...(multiClipMode && { multiClipMode }),
				...(elevenLabs && { elevenLabs }),
				title: primaryAsset.name,
				prompt: item.prompt,
				briefReceipt: { version: 1, characters: item.prompt.length, bytes: Buffer.byteLength(item.prompt, "utf8"), sha256: createHash("sha256").update(item.prompt, "utf8").digest("hex") },
				mode: item.mode,
				engine,
				...(engine === "local_vps" ? { providerChoice } : {}),
				...(engine === "hermes_picsart" ? { maxCredits } : {}),
				...(noVoiceMode && { noVoiceMode }),
				...(soundtrackMood && { soundtrackMood }),
				...(item.templateId && { templateId: item.templateId }),
				...(item.templateName && { templateName: item.templateName }),
				...(item.direction && { direction: item.direction }),
				...(item.layout && { layout: item.layout }),
				autoRender: engine === "hermes_picsart" ? true : args.autoRender,
				...(openLive && { openInEditor: true }),
				batchId,
				...(args.batchTitle && { batchTitle: args.batchTitle }),
				status: "queued",
				stage: "queued",
				createdAt: now(),
				updatedAt: now(),
			};
		});
		state.tasks.push(...tasks);
		if (tasks.some((t) => t.engine === "hermes_picsart")) {
			queueMicrotask(() => {
				void hermesPicsartTick().catch(() => {});
			});
		}
		return tasks;
	});
}
export function claimEdit(taskId) {
	id.parse(taskId);
	const context = currentEstudioContext();
	const nativeServerExecution = context.viaProxy && context.role === "native-editor-worker";
	if (nativeServerExecution && context.userId !== taskId) {
		throw new Error("O executor pertence a outro pedido.");
	}
	return changeWorkspace((state) => {
		expireStaleEdits(state);
		if (
			state.tasks.some(
				(t) =>
					(t.engine || "local_vps") !== "hermes_picsart" &&
					t.status === "editing" &&
					Date.now() - Date.parse(t.updatedAt) < EDITING_LEASE_MS,
			)
		)
			throw new Error("Outra edição está em andamento.");
		const task = state.tasks.find((t) => t.id === taskId);
		if (!task || task.status !== "queued")
			throw new Error(
				"Esta tarefa já foi iniciada. Não repetir automaticamente.",
			);
		if (task.engine === "hermes_picsart")
			throw new Error(
				"Esta tarefa está atribuída ao motor Hermes + Picsart em segundo plano.",
			);
		delete task.engineRunId;
		Object.assign(task, {
			status: "editing",
			nativeServerExecution,
			lease: randomBytes(32).toString("hex"),
			updatedAt: now(),
		});
		return task;
	});
}
export function adoptEdit(input) {
	const args = z
		.object({ taskId: id, projectId: z.string().uuid() })
		.strict()
		.parse(input);
	return changeWorkspace((state) => {
		expireStaleEdits(state);
		const task = state.tasks.find((candidate) => candidate.id === args.taskId);
		if (!task || task.status !== "editing" || task.projectId !== args.projectId)
			throw new Error(
				"A edição não pode ser aberta neste projeto. Volte ao conteúdo e inicie novamente.",
			);
		delete task.engineRunId;
		delete task.nativeServerExecution;
		task.lease = randomBytes(32).toString("hex");
		task.updatedAt = now();
		task.message = "Edição aberta ao vivo no Editor.";
		return task;
	});
}
export function updateEdit(input) {
	const args = z
		.object({
			taskId: id,
			lease: z.string().length(64),
			projectId: z.string().uuid().optional(),
			message: z.string().max(4000).optional(),
			status: z.enum(["editing", "review", "failed"]).optional(),
			stage: z
				.enum([
					"importing",
					"waiting",
					"transcribing",
					"editing",
					"rendering",
					"done",
				])
				.optional(),
			step: z.string().max(240).optional(),
			exportAssetId: id.optional(),
		})
		.strict()
		.parse(input);
	return changeWorkspace((state) => {
		const task = state.tasks.find((t) => t.id === args.taskId);
		if (!task || task.lease !== args.lease || task.status !== "editing")
			throw new Error("Execução encerrada ou pertencente a outro navegador.");
		if (
			args.exportAssetId &&
			!state.assets.some(
				(a) =>
					a.id === args.exportAssetId &&
					a.kind === "export" &&
					a.projectId === (args.projectId || task.projectId),
			)
		)
			throw new Error("Exportação não corresponde à tarefa.");
		const previousStage = task.stage;
		const { taskId: _id, lease: _lease, ...update } = args;
		Object.assign(task, update, { updatedAt: now() });
		if (
			args.stage === "waiting" &&
			previousStage !== "waiting" &&
			(task.engine || "local_vps") === "local_vps" &&
			readSettings().localVpsAutoDispatch !== false &&
			!Boolean(currentEstudioContext()?.viaProxy)
		) {
			queueMicrotask(() => {
				try {
					dispatchLocalVpsAgent({
						taskId: args.taskId,
						providerOverride: task.providerChoice,
					});
				} catch {
					// If no CLI is installed locally, keep manual MCP waiting mode intact.
				}
			});
		}
		return { ok: true };
	});
}
export function releaseEdit(input) {
	const args = z
		.object({ taskId: id, lease: z.string().length(64) })
		.strict()
		.parse(input);
	const orgId = currentOrgId();
	let belongsToAnotherLease = false;
	const outcome = changeWorkspace((state) => {
		const task = state.tasks.find((t) => t.id === args.taskId);
		if (
			task &&
			task.status === "editing" &&
			task.lease &&
			task.lease !== args.lease
		) {
			belongsToAnotherLease = true;
			return { ok: true, released: false };
		}
		if (!task || task.status !== "editing" || task.lease !== args.lease) {
			return { ok: true, released: false };
		}
		if (task.stage === "rendering" && task.projectId && task.engine !== "hermes_picsart") {
			task.status = "failed";
			task.lease = "";
			task.updatedAt = now();
			task.message = "A exportação foi interrompida. A timeline está salva para reexportação.";
			delete task.engineRunId;
			return { ok: true, released: true };
		}
		if (task.nativeServerExecution) {
			task.status = "failed";
			task.lease = "";
			task.updatedAt = now();
			task.message = "O executor do servidor foi interrompido. O projeto existente foi preservado.";
			delete task.engineRunId;
			return { ok: true, released: true };
		}
		task.status = "queued";
		task.stage = "queued";
		task.lease = "";
		const wasManualStart = task.manualStartRequested === true;
		delete task.manualStartRequested;
		delete task.projectId;
		delete task.engineRunId;
		delete task.step;
		task.message = wasManualStart && readSettings().localVpsAutoDispatch === false
			? "Edição pausada. Escolha Iniciar esta edição para continuar este pedido."
			: "Retomando edição na fila…";
		task.updatedAt = now();
		return { ok: true, released: true };
	});
	if (!belongsToAnotherLease) {
		cancelLocalVpsAgentRun(orgId, args.taskId);
		void notifyCrmCancelEditorAgent(orgId, args.taskId);
	}
	return outcome;
}
export function failOrphanEditFromServer(input) {
	const args = z
		.object({
			taskId: id,
			message: z.string().max(3900).optional(),
		})
		.strict()
		.parse(input);
	return changeWorkspace((state) => {
		const task = state.tasks.find(
			(t) => t.id === args.taskId && t.status === "editing",
		);
		if (!task) return { ok: true, updated: false };
		task.status = "failed";
		task.lease = "";
		delete task.engineRunId;
		task.updatedAt = now();
		task.message =
			(args.message && args.message.trim()) ||
			"A conexão com o editor foi interrompida antes de concluir a edição.";
		return { ok: true, updated: true };
	});
}
export function preparePublication(input, preflight) {
	const items = z.array(publicationItem).min(1).max(50).parse(input);
	return changeWorkspace((state) => {
		expirePendingProposalsInState(state, Date.now());
		validatePublications(items, state);
		const targets = new Set(
			items.map((item) => `${item.accountId}\0${item.assetId}`),
		);
		for (const current of state.proposals) {
			const overlaps = current.items.some((item) =>
				targets.has(`${item.accountId}\0${item.assetId}`),
			);
			if (
				rules().proposal_should_supersede(
					proposalStates.indexOf(current.status),
					Number(overlaps),
				)
			)
				current.status = "superseded";
		}
		const proposal = {
			id: randomUUID(),
			items,
			status: "pending",
			createdAt: now(),
			...(preflightMatches(preflight, items) ? { preflight } : {}),
		};
		state.proposals.push(proposal);
		return proposal;
	});
}

function preflightMatches(preflight, items) {
	return (
		preflight?.status === "passed" &&
		Array.isArray(preflight.items) &&
		preflight.items.length === items.length &&
		preflight.items.every(
			(result, index) =>
				result.assetId === items[index].assetId &&
				result.accountId === items[index].accountId,
		)
	);
}

function quotaRecord(payload) {
	return Array.isArray(payload?.data) ? payload.data[0] : payload;
}

export async function preflightPublications(
	input,
	{
		clientFactory = accountClient,
		probe = probeMedia,
		hostFactory = startMediaHost,
		verifyHostedUrl = true,
	} = {},
) {
	const items = z.array(publicationItem).min(1).max(50).parse(input);
	const state = readWorkspace();
	validatePublications(items, state);
	const accountChecks = new Map();
	const urlChecks = new Map();
	const results = [];

	for (const item of items) {
		const asset = state.assets.find(
			(candidate) => candidate.id === item.assetId,
		);
		const account = state.accounts.find(
			(candidate) => candidate.id === item.accountId,
		);
		try {
			const stat = await fs.promises.stat(asset.file);
			if (!stat.isFile() || stat.size !== asset.bytes)
				throw new Error(
					"o arquivo local foi removido ou alterado depois da importação",
				);
			const media = await probe(asset.file, "export");
			if (media.reelProfile?.compatible !== true)
				throw new Error("o perfil técnico do Reel não foi aprovado");

			if (!accountChecks.has(account.id)) {
				accountChecks.set(
					account.id,
					(async () => {
						const client = clientFactory(account.id);
						const profile = await client.profile();
						const canonicalId = String(profile?.id || "");
						if (!/^\d+$/.test(canonicalId) || !profile?.username)
							throw new Error(
								"a Meta não confirmou a identidade da conta selecionada",
							);
						if (
							!["Nova conta", "Conta importada"].includes(account.username) &&
							profile.username.toLowerCase() !== account.username.toLowerCase()
						)
							throw new Error(
								`o token pertence a @${profile.username}, não a @${account.username}`,
							);
						if (client.account) client.account.igUserId = canonicalId;
						if (
							account.loginType === "instagram" &&
							!["BUSINESS", "CREATOR", "MEDIA_CREATOR"].includes(
								profile?.account_type,
							)
						)
							throw new Error(
								"a conta precisa ser profissional (Business ou Creator)",
							);
						if (typeof client.publishingLimit !== "function")
							throw new Error(
								"não foi possível verificar a permissão de publicação",
							);
						const quota = quotaRecord(await client.publishingLimit());
						const used = Number(quota?.quota_usage);
						const total = Number(quota?.config?.quota_total);
						if (!Number.isFinite(used) || !Number.isFinite(total) || total < 1)
							throw new Error(
								"a Meta não retornou uma quota de publicação válida",
							);
						if (used >= total)
							throw new Error(
								`a quota da Meta foi atingida (${used}/${total} publicações)`,
							);
						return {
							used,
							total,
							canonicalId,
							username: profile.username,
						};
					})(),
				);
			}
			const quota = await accountChecks.get(account.id);
			if (
				account.igUserId !== quota.canonicalId ||
				account.username !== quota.username
			)
				changeWorkspace((current) => {
					const stored = current.accounts.find(
						(candidate) => candidate.id === account.id,
					);
					if (stored)
						Object.assign(stored, {
							igUserId: quota.canonicalId,
							username: quota.username,
							status: "connected",
							error: null,
							verifiedAt: now(),
						});
				});
			const transport =
				account.loginType === "instagram" ? "hosted_url" : "resumable";

			if (
				transport === "hosted_url" &&
				verifyHostedUrl &&
				!urlChecks.has(asset.id)
			) {
				urlChecks.set(
					asset.id,
					(async () => {
						const host = await hostFactory(asset.file);
						try {
							const url = new URL(host.videoUrl);
							if (url.protocol !== "https:")
								throw new Error("o endereço público do vídeo não usa HTTPS");
							return true;
						} finally {
							await host.stop();
						}
					})(),
				);
			}
			if (transport === "hosted_url" && verifyHostedUrl)
				await urlChecks.get(asset.id);

			results.push({
				assetId: item.assetId,
				accountId: item.accountId,
				transport,
				checks: [
					`Arquivo íntegro: ${(asset.bytes / 1024 / 1024).toFixed(1)} MB`,
					`Vídeo: ${media.codec?.toUpperCase()} ${media.width}×${media.height}, ${media.reelProfile.fps.toFixed(2)} FPS`,
					media.reelProfile.audioSampleRate
						? `Áudio: AAC, ${media.reelProfile.audioSampleRate / 1000} kHz, ${media.reelProfile.audioChannels} canal(is)`
						: "Áudio: ausente (permitido)",
					"MP4: fast start, sem listas de edição e dentro dos limites da Meta",
					`Conta @${account.username}: token, perfil profissional e permissão confirmados`,
					`Quota da Meta disponível: ${quota.used}/${quota.total} usada`,
					transport === "hosted_url" && verifyHostedUrl
						? "URL HTTPS temporária criada e conteúdo verificado"
						: transport === "hosted_url"
							? "Componente de entrega aprovado na revisão deste plano"
							: "Envio resumível disponível para Facebook Login for Business",
				],
			});
		} catch (error) {
			throw new Error(
				`Pré-validação de “${asset?.name || item.assetId}” para @${account?.username || item.accountId} falhou: ${error.message}`,
			);
		}
	}
	return {
		status: "passed",
		checkedAt: now(),
		items: results,
	};
}

export async function preflightPublicationProposal(proposalId, options) {
	id.parse(proposalId);
	expirePublicationProposals();
	const proposal = readWorkspace().proposals.find(
		(candidate) => candidate.id === proposalId,
	);
	if (!proposal) throw new Error("Plano não encontrado.");
	if (proposal.status !== "pending")
		throw new Error("Este plano não está disponível para agendamento.");
	const hostedUrlWasChecked =
		proposal.preflight?.status === "passed" &&
		Date.now() - Date.parse(proposal.preflight.checkedAt) <= PROPOSAL_TTL_MS &&
		proposal.preflight.items.some((item) => item.transport === "hosted_url");
	return preflightPublications(proposal.items, {
		...options,
		verifyHostedUrl: !hostedUrlWasChecked,
	});
}

function validatePublications(items, state) {
	const settings = readSettings();
	const day = (value) =>
		new Intl.DateTimeFormat("en-CA", {
			timeZone: settings.timeZone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
		}).format(new Date(value));
	const planned = state.publications.filter(
		(j) => !["cancelled", "failed"].includes(j.status),
	);
	for (const item of items) {
		const asset = state.assets.find(
			(a) => a.id === item.assetId && a.kind === "export",
		);
		if (!asset)
			throw new Error(
				"Publique somente uma exportação final. O vídeo bruto não será enviado por engano.",
			);
		if (
			asset.mimeType !== "video/mp4" ||
			!asset.file ||
			!fs.existsSync(asset.file)
		)
			throw new Error(
				"O arquivo MP4 final não está disponível neste computador. Importe-o novamente antes de agendar.",
			);
		if (fs.statSync(asset.file).size !== asset.bytes)
			throw new Error(
				"O arquivo final mudou depois da validação. Importe-o novamente antes de agendar.",
			);
		if (asset.media?.reelProfile?.compatible !== true)
			throw new Error(
				"Este vídeo foi adicionado antes da validação completa do Instagram. Exporte ou importe o MP4 novamente para validar 48 kHz e 128 kbps antes de agendar.",
			);
		const account = state.accounts.find((a) => a.id === item.accountId);
		if (account?.status !== "connected" || !vault().accounts[item.accountId])
			throw new Error(
				"Valide a conta de destino em Configurações → Instagram.",
			);
		const used = planned.filter(
			(j) =>
				j.accountId === item.accountId &&
				day(j.publishAt) === day(item.publishAt),
		).length;
		if (
			!rules().schedule_allowed(
				Date.now(),
				Date.parse(item.publishAt),
				used,
				settings.dailyLimit,
			)
		)
			throw new Error(
				"Horário inválido, vencido ou limite diário da conta atingido.",
			);
		if (
			planned.some(
				(j) =>
					j.accountId === item.accountId &&
					j.assetId === item.assetId &&
					j.publishAt === item.publishAt,
			)
		)
			throw new Error("Esta publicação já está na fila.");
		planned.push(item);
	}
}
export function confirmPublication(proposalId, preflight) {
	id.parse(proposalId);
	expirePublicationProposals();
	return changeWorkspace((state) => {
		const proposal = state.proposals.find((p) => p.id === proposalId);
		if (!proposal) throw new Error("Plano não encontrado.");
		if (proposal.status === "confirmed") return { alreadyConfirmed: true };
		if (proposal.status === "expired")
			throw new Error(
				"Revise um novo plano; a confirmação expirou após 30 minutos.",
			);
		if (proposal.status === "superseded")
			throw new Error(
				"Este plano foi substituído por uma revisão mais recente.",
			);
		if (proposal.status !== "pending")
			throw new Error("Este plano não está mais disponível para confirmação.");
		if (!preflightMatches(preflight, proposal.items))
			throw new Error(
				"O pré-voo obrigatório não foi concluído. Revise o plano novamente antes de agendar.",
			);
		validatePublications(proposal.items, state);
		const jobs = proposal.items.map((item) => ({
			...item,
			id: randomUUID(),
			status: "scheduled",
			createdAt: now(),
		}));
		state.publications.push(...jobs);
		proposal.status = "confirmed";
		return { jobs };
	});
}
export function cancelPublication(jobId) {
	return changeWorkspace((state) => {
		const job = state.publications.find((j) => j.id === id.parse(jobId));
		if (!job) throw new Error("Publicação não encontrada.");
		transition(job, "cancelled");
		return { ok: true };
	});
}

export function reschedulePublication(input) {
	const args = z
		.object({
			itemId: id.optional(),
			jobId: id.optional(),
			publishAt: z.string().datetime({ offset: true }),
		})
		.strict()
		.parse(input);
	const targetId = args.itemId || args.jobId;
	if (!targetId) throw new Error("Informe a publicação a reagendar.");
	return changeWorkspace((state) => {
		const job = state.publications.find((j) => j.id === targetId);
		if (!job) throw new Error("Publicação não encontrada.");
		if (!["needs_review", "failed"].includes(job.status)) {
			throw new Error(
				"Só é possível reagendar publicações que falharam ou aguardam revisão.",
			);
		}
		const candidate = {
			assetId: job.assetId,
			accountId: job.accountId,
			caption: job.caption || "",
			publishAt: args.publishAt,
		};
		validatePublications([candidate], {
			...state,
			publications: state.publications.filter((j) => j.id !== job.id),
		});
		job.publishAt = args.publishAt;
		job.status = "scheduled";
		delete job.error;
		delete job.containerId;
		delete job.deliveryStage;
		delete job.providerStatus;
		delete job.statusChecks;
		delete job.lastCheckedAt;
		delete job.lastProviderError;
		delete job.deliveryAttempts;
		job.nextDeliveryAttemptAt = null;
		return { ok: true, publication: job };
	});
}

function hasSavedNativeEdits(projectId) {
	const project = getDocument({ root: dataRoot(), namespace: "projects", key: projectId });
	if (!Array.isArray(project?.scenes)) return false;
	return project.scenes.some(({ tracks }) => {
		const main = tracks?.main?.elements || [];
		return tracks?.overlay?.some((track) => track.elements?.length) ||
			tracks?.audio?.some((track) => track.elements?.length) ||
			main.length > 1 ||
			main.some((clip) => clip.trimStart > 0 || clip.trimEnd > 0 ||
				clip.effects?.some((effect) => effect.enabled) || clip.cutout || clip.retime ||
				Object.keys(clip.animations || {}).length);
	});
}

export function retryExport(taskId) {
	if (!readSettings().allowEdits) throw new Error("Permita edições nas configurações do Estúdio.");
	return changeWorkspace((state) => {
		expireStaleEdits(state);
		const task = state.tasks.find((item) => item.id === id.parse(taskId));
		if (!task || task.engine === "hermes_picsart" || task.retriedBy || !task.projectId)
			throw new Error("Não há timeline própria disponível para reexportar.");
		if (task.exportOnlyRequested && ["queued", "editing", "review"].includes(task.status)) return task;
		// Rendering was already verified by the editor. An interrupted edit needs a saved change.
		const hasExportableTimeline = task.stage === "rendering" ||
			(task.stage === "editing" && hasSavedNativeEdits(task.projectId));
		if (!["failed", "cancelled"].includes(task.status) || !hasExportableTimeline)
			throw new Error("A tarefa precisa ter uma edição salva na timeline para exportar.");
		delete task.lease;
		delete task.engineRunId;
		Object.assign(task, {
			status: "queued",
			exportOnlyRequested: true,
			manualStartRequested: true,
			openInEditor: false,
			updatedAt: now(),
			message: "Reexportação da timeline salva solicitada.",
		});
		return task;
	});
}

/** Queues a failed or cancelled video again with the same settings (new project). */
export function retryEdit(taskId) {
	const selected = readWorkspace().tasks.find((task) => task.id === id.parse(taskId));
	if (selected?.engine !== "hermes_picsart" && selected?.stage === "rendering" &&
		selected.projectId && ["failed", "cancelled"].includes(selected.status))
		return retryExport(taskId);
	return changeWorkspace((state) => {
		expireStaleEdits(state);
		const task = state.tasks.find((t) => t.id === id.parse(taskId));
		if (task?.engine === "hermes_picsart") {
			if (task.hermesRunPhase === "result" && ["queued", "editing", "review"].includes(task.status)) return task;
			const recovery = readHermesResult(task.id);
			if (["failed", "cancelled"].includes(task.status) && recovery) {
				Object.assign(task, {
					status: "queued",
					stage: "rendering",
					hermesRunPhase: recovery.checkpoint ? "submitted" : "result",
					updatedAt: now(),
					message: recovery.checkpoint ? "Consulta ao job existente solicitada, sem novo planejamento." : "Finalização do MP4 salvo solicitada.",
				});
				queueMicrotask(() => void hermesPicsartTick().catch(() => {}));
				return task;
			}
			if (["submitted", "result"].includes(task.hermesRunPhase)) {
				throw new Error("Confira o trabalho no Picsart antes de solicitar uma nova edição.");
			}
		}
		if (!task || !["failed", "cancelled"].includes(task.status))
			throw new Error(
				"Só é possível tentar de novo edições que falharam ou foram canceladas.",
			);
		const currentOrg = currentOrgId();
		const sourceIds =
			Array.isArray(task.sourceAssetIds) && task.sourceAssetIds.length > 0
				? [...new Set(task.sourceAssetIds)]
				: task.assetId
					? [task.assetId]
					: [];
		const requiredAssetIds = [
			...sourceIds,
			...(task.layout?.assetId ? [task.layout.assetId] : []),
		];
		for (const reqId of requiredAssetIds) {
			const asset = state.assets.find(
				(a) => a.id === reqId && a.kind === "source",
			);
			if (
				!asset ||
				(asset.orgId && currentOrg && asset.orgId !== currentOrg) ||
				(asset.organizationId &&
					currentOrg &&
					asset.organizationId !== currentOrg)
			) {
				throw new Error(
					"Um dos vídeos brutos desta tarefa não está mais disponível no Estúdio.",
				);
			}
		}
		const busy = activeAssetIds(state, task.id);
		if (requiredAssetIds.some((reqId) => busy.has(reqId)))
			throw new Error("Este vídeo já está na fila.");
		const {
			lease: _lease,
			retriedBy: _retriedBy,
			projectId: _projectId,
			exportAssetId: _exportAssetId,
			engineRunId: _engineRunId,
			hermesRunPhase: _hermesRunPhase,
			message: _message,
			step: _step,
			manualStartRequested: _manualStartRequested,
			exportOnlyRequested: _exportOnlyRequested,
			...settings
		} = task;
		const retry = {
			...settings,
			...(sourceIds.length > 1 ? { sourceAssetIds: sourceIds } : {}),
			...(task.multiClipMode ? { multiClipMode: task.multiClipMode } : {}),
			...(task.elevenLabs ? { elevenLabs: { ...task.elevenLabs } } : {}),
			id: randomUUID(),
			status: "queued",
			stage: "queued",
			createdAt: now(),
			updatedAt: now(),
		};
		state.tasks.push(retry);
		// The failed attempt stays in history but the queue shows only its replacement.
		task.retriedBy = retry.id;
		if ((retry.engine || "local_vps") === "hermes_picsart") {
			queueMicrotask(() => {
				void hermesPicsartTick().catch(() => {});
			});
		}
		return retry;
	});
}
/** Explicitly starts only the selected native task, preserving the global pause. */
export function startEdit(taskId) {
	const parsedId = id.parse(taskId);
	if (!readSettings().allowEdits) throw new Error("Permita edições nas configurações antes de iniciar esta edição.");
	const workspace = readWorkspace();
	const selected = workspace.tasks.find((task) => task.id === parsedId);
	if (!selected || selected.engine === "hermes_picsart") throw new Error("Selecione uma tarefa do editor nativo.");
	if (selected.stage === "rendering" && selected.projectId && ["failed", "cancelled"].includes(selected.status))
		return retryExport(parsedId);
	const existingRetry = selected.retriedBy && workspace.tasks.find((task) => task.id === selected.retriedBy);
	if (existingRetry?.status === "editing") return existingRetry;
	if (existingRetry?.status === "queued" && existingRetry.manualStartRequested === true) return existingRetry;
	if (selected.status === "queued" && selected.manualStartRequested === true) return selected;
	if (!["queued", "failed", "cancelled"].includes(selected.status)) throw new Error("Esta edição já foi iniciada ou concluída.");
	const nextId = existingRetry?.status === "queued" ? existingRetry.id
		: selected.status === "queued" ? selected.id : retryEdit(parsedId).id;
	return changeWorkspace((state) => {
		const task = state.tasks.find((item) => item.id === nextId);
		task.manualStartRequested = true;
		task.openInEditor = false;
		task.updatedAt = now();
		task.message = "Início solicitado para esta edição. As demais continuam pausadas.";
		return task;
	});
}
export function cancelEdit(taskId) {
	const parsedId = id.parse(taskId);
	const orgId = currentOrgId();
	cancelLocalVpsAgentRun(orgId, parsedId);
	cancelHermesPicsartRun(orgId, parsedId);
	void notifyCrmCancelEditorAgent(orgId, parsedId);
	return changeWorkspace((state) => {
		const task = state.tasks.find((t) => t.id === parsedId);
		if (!task || !["queued", "editing"].includes(task.status))
			throw new Error("A tarefa já foi encerrada.");
		delete task.engineRunId;
		task.status = "cancelled";
		task.lease = "";
		task.updatedAt = now();
		task.message =
			"Cancelada pelo usuário. Alterações já salvas foram preservadas.";
		return { ok: true };
	});
}

export function deleteTask(input) {
	const rawId =
		typeof input === "object" && input !== null ? input.taskId : input;
	const parsedId = id.parse(rawId);
	const orgId = currentOrgId();
	const result = changeWorkspace((state) => {
		const index = state.tasks.findIndex((t) => t.id === parsedId);
		if (index === -1) throw new Error("Tarefa não encontrada.");
		const task = state.tasks[index];
		if (task.status === "editing") {
			throw new Error(
				"Cancele a edição em andamento antes de excluir a tarefa.",
			);
		}
		if (task.status === "queued") {
			cancelLocalVpsAgentRun(orgId, parsedId);
			cancelHermesPicsartRun(orgId, parsedId);
		}
		state.tasks.splice(index, 1);
		return { ok: true, taskId: parsedId };
	});
	try {
		clearHermesResult(parsedId);
	} catch {
		console.warn("Estúdio: não foi possível limpar a cópia de recuperação do Hermes.");
	}
	return result;
}

export function deleteAsset(input) {
	const rawId =
		typeof input === "object" && input !== null
			? input.assetId || input.id
			: input;
	const assetId = id.parse(rawId);
	let fileToDelete = "";
	const outcome = changeWorkspace((state) => {
		expireStaleEdits(state);
		const index = state.assets.findIndex((a) => a.id === assetId);
		if (index === -1) throw new Error("Arquivo de mídia não encontrado.");
		const busy = activeAssetIds(state);
		if (
			busy.has(assetId) ||
			state.tasks.some(
				(t) =>
					["queued", "editing"].includes(t.status) &&
					(t.assetId === assetId ||
						t.layout?.assetId === assetId ||
						t.sourceAssetIds?.includes(assetId) ||
						t.exportAssetId === assetId),
			)
		) {
			throw new Error(
				"Não é possível remover este arquivo enquanto uma edição estiver em andamento.",
			);
		}
		if (
			state.publications.some(
				(p) =>
					p.assetId === assetId &&
					["scheduled", "uploading", "processing", "publishing"].includes(
						p.status,
					),
			) ||
			(state.socialPublications || []).some(
				(sp) =>
					sp.assetId === assetId &&
					(["scheduled", "publishing"].includes(sp.status) ||
						(sp.targets || []).some((t) =>
							["scheduled", "publishing", "submitting", "pending"].includes(
								String(t?.status || "").toLowerCase(),
							),
						)),
			)
		) {
			throw new Error(
				"Cancele a publicação agendada antes de remover esta exportação.",
			);
		}
		const [removed] = state.assets.splice(index, 1);
		fileToDelete = removed?.file || "";
		return { ok: true, assetId };
	});
	if (fileToDelete) {
		void fs.promises.unlink(fileToDelete).catch(() => {});
	}
	return outcome;
}
