import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
	atomicJson,
	changeWorkspace,
	dataRoot,
	publicSettings,
	readSettings,
	readWorkspace,
	repoRoot,
	saveSettings,
	saveVault,
	vault,
} from "./store.mjs";
import {
	currentOrgId,
	proxySharedSecret,
	runWithEstudioContext,
} from "./request-context.mjs";
import { buildSafeSpawnSpec, findExecutable, spawnSafe } from "./spawn-safe.mjs";
import { resolveCrmInternalBaseUrl } from "./crm-internal.mjs";

const activeRuns = (globalThis.__estudioLocalAgentRuns ??= new Map());
const cancelBridgeErrors = (globalThis.__estudioCancelBridgeErrors ??= new Map());
const cliAuthCache = (globalThis.__estudioCliAuthCache ??= {
	checkedAt: 0,
	claudeCliAuthenticated: false,
	codexCliAuthenticated: false,
});

function findAdditionalCliBinary(kind) {
	const home = os.homedir();
	if (kind === "claude") {
		const candidates =
			process.platform === "win32"
				? [
						path.join(home, ".local", "bin", "claude.exe"),
						path.join(process.env.APPDATA || "", "npm", "claude.cmd"),
						path.join(
							process.env.LOCALAPPDATA || "",
							"AnthropicClaude",
							"claude.exe",
						),
					]
				: [
						path.join(home, ".local", "bin", "claude"),
						"/usr/local/bin/claude",
					];
		return candidates.find((item) => item && fs.existsSync(item)) || "";
	}
	if (kind === "codex" && process.platform === "win32") {
		const codexBinsDir = path.join(
			process.env.LOCALAPPDATA || "",
			"OpenAI",
			"Codex",
			"bin",
		);
		if (fs.existsSync(codexBinsDir)) {
			try {
				for (const sub of fs.readdirSync(codexBinsDir)) {
					const exe = path.join(codexBinsDir, sub, "codex.exe");
					if (fs.existsSync(exe)) return exe;
				}
			} catch {
				// Ignore unreadable app directory.
			}
		}
		const npmCmd = path.join(process.env.APPDATA || "", "npm", "codex.cmd");
		if (npmCmd && fs.existsSync(npmCmd)) return npmCmd;
	}
	return "";
}

export function detectLocalAgentClis() {
	return {
		claudePath: findExecutable("claude") || findAdditionalCliBinary("claude"),
		codexPath: findExecutable("codex") || findAdditionalCliBinary("codex"),
	};
}

export function preferredNodeCommand() {
	return findExecutable("node") ? "node" : process.execPath;
}

function claudeConfigPaths() {
	const home = os.homedir();
	const list = [path.join(home, ".claude.json")];
	if (process.platform === "win32" && process.env.APPDATA) {
		const desktopDir = path.join(process.env.APPDATA, "Claude");
		if (fs.existsSync(desktopDir)) {
			list.push(path.join(desktopDir, "claude_desktop_config.json"));
		}
	} else if (process.platform === "darwin") {
		const desktopDir = path.join(
			home,
			"Library",
			"Application Support",
			"Claude",
		);
		if (fs.existsSync(desktopDir)) {
			list.push(path.join(desktopDir, "claude_desktop_config.json"));
		}
	} else {
		const desktopDir = path.join(home, ".config", "Claude");
		if (fs.existsSync(desktopDir)) {
			list.push(path.join(desktopDir, "claude_desktop_config.json"));
		}
	}
	return list;
}

function codexConfigPath() {
	return path.join(os.homedir(), ".codex", "config.toml");
}

function isClaudeMcpConfigured(expectedToken) {
	try {
		for (const file of claudeConfigPaths()) {
			if (!fs.existsSync(file)) continue;
			const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
			const entry = parsed?.mcpServers?.ai_edita;
			if (!entry) continue;
			if (!expectedToken) return true;
			if (entry?.env?.OPENCUT_MCP_TOKEN === expectedToken) return true;
		}
	} catch {
		// Ignore malformed third-party file during status read.
	}
	return false;
}

function isCodexMcpConfigured(expectedToken) {
	try {
		const file = codexConfigPath();
		if (!fs.existsSync(file)) return false;
		const content = fs.readFileSync(file, "utf8");
		if (!content.includes("[mcp_servers.ai_edita]")) return false;
		if (!expectedToken) return true;
		return content.includes(`OPENCUT_MCP_TOKEN = ${JSON.stringify(expectedToken)}`);
	} catch {
		return false;
	}
}

function countConnectedEditors(orgId) {
	const sessions = globalThis.__openCutIntegrationsV1;
	if (!(sessions instanceof Map)) return 0;
	const now = Date.now();
	let count = 0;
	for (const session of sessions.values()) {
		if (session.orgId === orgId && now - session.lastSeen < 120_000) {
			count++;
		}
	}
	return count;
}

function probeCliAuthSync(binPath, args) {
	if (!binPath) return { ok: false, stdout: "" };
	try {
		const spec = buildSafeSpawnSpec(binPath, args);
		const res = spawnSync(spec.command, spec.args, {
			encoding: "utf8",
			timeout: 3500,
			windowsHide: true,
			shell: spec.shell,
			windowsVerbatimArguments: spec.windowsVerbatimArguments,
		});
		const combined = `${res.stdout || ""}\n${res.stderr || ""}`.trim();
		return { ok: res.status === 0, stdout: combined };
	} catch {
		return { ok: false, stdout: "" };
	}
}

function readRealCliAuth(clis) {
	const now = Date.now();
	if (now - cliAuthCache.checkedAt < 15_000) {
		return {
			claudeCliAuthenticated: cliAuthCache.claudeCliAuthenticated,
			codexCliAuthenticated: cliAuthCache.codexCliAuthenticated,
		};
	}

	let claudeOk = false;
	if (clis.claudePath) {
		const check = probeCliAuthSync(clis.claudePath, ["auth", "status"]);
		const lower = check.stdout.toLowerCase();
		claudeOk =
			check.ok &&
			!lower.includes("not logged in") &&
			!lower.includes("logged out") &&
			!lower.includes("expired");
	}

	let codexOk = false;
	if (clis.codexPath) {
		const check = probeCliAuthSync(clis.codexPath, ["login", "status"]);
		const lower = check.stdout.toLowerCase();
		codexOk =
			check.ok &&
			(lower.includes("logged in") || lower.includes("authenticated")) &&
			!lower.includes("not logged in");
	}

	cliAuthCache.checkedAt = now;
	cliAuthCache.claudeCliAuthenticated = claudeOk;
	cliAuthCache.codexCliAuthenticated = codexOk;
	return {
		claudeCliAuthenticated: claudeOk,
		codexCliAuthenticated: codexOk,
	};
}

export function localAgentDiagnostics() {
	const clis = detectLocalAgentClis();
	const cliAuth = readRealCliAuth(clis);
	const settings = readSettings();
	const orgId = currentOrgId();
	const currentToken = vault().mcpToken || "";
	const activeForOrg = [...activeRuns.values()].filter(
		(run) => run.orgId === orgId && !run.exited,
	).length;
	return {
		claudeInstalled: Boolean(clis.claudePath),
		codexInstalled: Boolean(clis.codexPath),
		claudeCliAuthenticated: cliAuth.claudeCliAuthenticated,
		codexCliAuthenticated: cliAuth.codexCliAuthenticated,
		claudeMcpConfigured: isClaudeMcpConfigured(currentToken),
		codexMcpConfigured: isCodexMcpConfigured(currentToken),
		connectedEditors: countConnectedEditors(orgId),
		autoDispatch: settings.localVpsAutoDispatch !== false,
		preferredProvider:
			settings.localVpsProvider === "openai" ? "openai" : "claude",
		activeRuns: activeForOrg,
		lastCancelError: cancelBridgeErrors.get(orgId || "") || null,
	};
}

function ensureMcpToken() {
	const secrets = vault();
	if (!secrets.mcpToken) {
		secrets.mcpToken = randomBytes(32).toString("hex");
		saveVault(secrets);
	}
	return secrets.mcpToken;
}

function upsertCodexTomlAiEditaSection(existingText, sectionLines) {
	const lines = existingText ? existingText.split(/\r?\n/) : [];
	const kept = [];
	let skipping = false;
	for (const line of lines) {
		const headerMatch = line.match(/^\s*\[([^\]]+)\]\s*$/);
		if (headerMatch) {
			const sectionName = headerMatch[1].trim();
			skipping =
				sectionName === "mcp_servers.ai_edita" ||
				sectionName.startsWith("mcp_servers.ai_edita.");
		}
		if (!skipping) kept.push(line);
	}
	while (kept.length > 0 && kept[kept.length - 1].trim() === "") {
		kept.pop();
	}
	const prefix = kept.length > 0 ? `${kept.join("\n")}\n\n` : "";
	return `${prefix}${sectionLines.join("\n")}\n`;
}

export function activateLocalMcpClient({
	target = "both",
	appOrigin = "",
} = {}) {
	const orgId = currentOrgId();
	const mcpToken = ensureMcpToken();
	const current = readSettings();
	const nextSettings = {
		...current,
		autoConnect: true,
		allowEdits: true,
		revision: (current.revision || 0) + 1,
	};
	saveSettings(nextSettings);

	// Sync live editor sessions immediately so open tabs accept MCP edits at once.
	const sessions = globalThis.__openCutIntegrationsV1;
	if (sessions instanceof Map) {
		for (const session of sessions.values()) {
			if (session.orgId === orgId) {
				session.allowEdits = true;
				session.sharedRevision = nextSettings.revision;
			}
		}
	}

	const nodeCommand = preferredNodeCommand();
	const scriptPath = path.join(repoRoot(), "scripts", "opencut-mcp.mjs");
	const cleanOrigin = (appOrigin || "http://localhost:3000").replace(/\/+$/, "");
	const mcpEnv = {
		OPENCUT_URL: cleanOrigin,
		OPENCUT_MCP_TOKEN: mcpToken,
		...(orgId ? { AI_EDITA_ORG_ID: orgId } : {}),
	};

	const updatedFiles = [];

	if (target === "claude" || target === "both") {
		for (const file of claudeConfigPaths()) {
			let doc = {};
			if (fs.existsSync(file)) {
				const raw = fs.readFileSync(file, "utf8").trim();
				if (raw) {
					doc = JSON.parse(raw);
				}
			}
			doc.mcpServers = {
				...(doc.mcpServers && typeof doc.mcpServers === "object"
					? doc.mcpServers
					: {}),
				ai_edita: {
					type: "stdio",
					command: nodeCommand,
					args: [scriptPath],
					env: mcpEnv,
				},
			};
			atomicJson(file, doc);
			updatedFiles.push(file);
		}
	}

	if (target === "codex" || target === "both") {
		const file = codexConfigPath();
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
		const sectionLines = [
			"[mcp_servers.ai_edita]",
			`command = ${JSON.stringify(nodeCommand)}`,
			`args = [${JSON.stringify(scriptPath)}]`,
			"startup_timeout_sec = 30",
			"",
			"[mcp_servers.ai_edita.env]",
			`OPENCUT_URL = ${JSON.stringify(mcpEnv.OPENCUT_URL)}`,
			`OPENCUT_MCP_TOKEN = ${JSON.stringify(mcpEnv.OPENCUT_MCP_TOKEN)}`,
			...(orgId ? [`AI_EDITA_ORG_ID = ${JSON.stringify(orgId)}`] : []),
		];
		const updatedToml = upsertCodexTomlAiEditaSection(existing, sectionLines);
		const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
		fs.writeFileSync(tmp, updatedToml, { mode: 0o600 });
		fs.renameSync(tmp, file);
		updatedFiles.push(file);
	}

	return {
		activated: true,
		target,
		updatedFiles,
		settings: publicSettings(),
		diagnostics: localAgentDiagnostics(),
	};
}

function localEstudioOrigin() {
	const port = process.env.PORT || process.env.AI_EDITA_PORT || "3030";
	const basePath = (process.env.NEXT_PUBLIC_ESTUDIO_BASE_PATH || "").replace(
		/\/+$/,
		"",
	);
	return `http://127.0.0.1:${port}${basePath}`;
}

async function notifyBlockedEditRequest({
	origin,
	mcpToken,
	orgId,
	projectId,
	summary,
}) {
	if (!mcpToken) return;
	const headers = {
		"Content-Type": "application/json",
		Authorization: `Bearer ${mcpToken}`,
		...(orgId ? { "x-estudio-org-id": orgId } : {}),
		...(projectId ? { "x-ai-project": projectId } : {}),
	};
	const secret = proxySharedSecret();
	if (secret.length >= 16) {
		const ts = String(Date.now());
		headers["x-estudio-mcp-ts"] = ts;
		headers["x-estudio-mcp-sig"] = createHmac("sha256", secret)
			.update(`mcp-bridge:v1:${ts}`)
			.digest("hex");
	}
	try {
		await fetch(`${origin}/api/integrations/mcp`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				action: "call",
				name: "finish_edit_request",
				arguments: {
					result: "blocked",
					summary: String(summary || "Execução encerrada antes da conclusão.").slice(
						0,
						3800,
					),
				},
				requestId: randomUUID(),
			}),
			signal: AbortSignal.timeout(10_000),
		});
	} catch {
		// Se nenhuma aba do editor estiver aguardando o MCP, ignora silenciosamente.
	}
}

export async function notifyCrmCancelEditorAgent(orgId, taskId) {
	if (!taskId) return;
	const effectiveOrgId = orgId || currentOrgId();
	const headers = {
		"Content-Type": "application/json",
		...(effectiveOrgId ? { "x-estudio-org-id": effectiveOrgId } : {}),
	};
	const secret = proxySharedSecret();
	if (secret.length >= 16) {
		const ts = String(Date.now());
		headers["x-estudio-mcp-ts"] = ts;
		headers["x-estudio-mcp-sig"] = createHmac("sha256", secret)
			.update(`mcp-bridge:v1:${ts}`)
			.digest("hex");
	}
	try {
		const crmBaseUrl = resolveCrmInternalBaseUrl();
		const response = await fetch(`${crmBaseUrl}/api/v1/estudio/ai`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				action: "cancel_editor_agent",
				taskId,
			}),
			signal: AbortSignal.timeout(5_000),
		});
		await response.body?.cancel().catch(() => {});
		if (!response.ok) throw new Error("cancel_bridge_failed");
		cancelBridgeErrors.delete(effectiveOrgId || "");
		return { ok: true };
	} catch {
		const detail = "Não foi possível confirmar a parada do agente no CRM. Confira a conexão interna antes de iniciar outra edição.";
		if (!cancelBridgeErrors.has(effectiveOrgId || "")) {
			process.stderr.write(JSON.stringify({ event: "estudio.cancel_bridge_failed", orgId: effectiveOrgId || null }) + "\n");
		}
		cancelBridgeErrors.set(effectiveOrgId || "", detail);
		return { ok: false, error: detail };
	}
}

export function cancelLocalVpsAgentRun(orgId, taskId) {
	const runKey = `${orgId || ""}:${taskId}`;
	const run = activeRuns.get(runKey);
	if (!run) return { cancelled: false };
	run.cancelled = true;
	if (run.graceTimer) {
		clearTimeout(run.graceTimer);
		run.graceTimer = null;
	}
	activeRuns.delete(runKey);
	try {
		run.child?.kill();
	} catch {
		// Processo já encerrado.
	}
	return { cancelled: true };
}

export function dispatchLocalVpsAgent({
	taskId,
	providerOverride,
} = {}) {
	const orgId = currentOrgId();
	const workspace = readWorkspace();
	const task = workspace.tasks.find((item) => item.id === taskId);
	if (!task) throw new Error("Tarefa não encontrada na fila.");
	if ((task.engine || "local_vps") !== "local_vps") {
		throw new Error("Esta tarefa usa o motor Hermes + Picsart.");
	}
	if (task.status !== "editing") {
		return { dispatched: false, reason: "task_not_editing" };
	}
	const runKey = `${orgId}:${task.id}`;
	const existingRun = activeRuns.get(runKey);
	if (existingRun && !existingRun.exited) {
		return { dispatched: false, reason: "already_running" };
	}
	if (existingRun && existingRun.exited) {
		if (existingRun.graceTimer) {
			clearTimeout(existingRun.graceTimer);
			existingRun.graceTimer = null;
		}
		existingRun.cancelled = true;
		activeRuns.delete(runKey);
	}

	const settings = readSettings();
	const provider =
		providerOverride ||
		task.providerChoice ||
		settings.localVpsProvider ||
		"claude";
	const clis = detectLocalAgentClis();
	const chosenBin =
		provider === "openai"
			? clis.codexPath || clis.claudePath
			: clis.claudePath || clis.codexPath;
	const chosenKind =
		chosenBin === clis.codexPath && clis.codexPath ? "openai" : "claude";

	if (!chosenBin) {
		return {
			dispatched: false,
			reason: "cli_not_installed",
			detail:
				"Nenhum CLI local (claude/codex) detectado no servidor; aguardando conexão MCP externa.",
		};
	}

	const mcpToken = ensureMcpToken();
	const nodeCommand = preferredNodeCommand();
	const scriptPath = path.join(repoRoot(), "scripts", "opencut-mcp.mjs");
	const origin = localEstudioOrigin();
	const tempDir = fs.mkdtempSync(
		path.join(os.tmpdir(), "estudio-local-agent-"),
	);
	const mcpConfigFile = path.join(tempDir, "mcp-config.json");
	const mcpEnv = {
		OPENCUT_URL: origin,
		OPENCUT_MCP_TOKEN: mcpToken,
		...(orgId ? { AI_EDITA_ORG_ID: orgId } : {}),
		...(task.projectId ? { OPENCUT_PROJECT_ID: task.projectId } : {}),
	};
	fs.writeFileSync(
		mcpConfigFile,
		JSON.stringify(
			{
				mcpServers: {
					ai_edita: {
						command: nodeCommand,
						args: [scriptPath],
						env: mcpEnv,
					},
				},
			},
			null,
			2,
		),
		{ mode: 0o600 },
	);

	const agentInstruction = [
		"Conecte-se imediatamente ao servidor MCP `ai_edita`.",
		"1. Chame `get_edit_request` para ler o vídeo aberto, a transcrição, o template/estilo e o guia de edição (`/cerebro`).",
		"2. Execute toda a edição solicitada na timeline respeitando rigorosamente o pedido e o cérebro.",
		"3. Inspecione quadros se necessário e chame `finish_edit_request` ao concluir.",
	].join("\n");

	const secrets = vault();
	const childEnv = {
		...process.env,
		...mcpEnv,
		...(secrets.anthropicApiKey
			? { ANTHROPIC_API_KEY: secrets.anthropicApiKey }
			: {}),
		...(secrets.openaiApiKey ? { OPENAI_API_KEY: secrets.openaiApiKey } : {}),
	};

	const args =
		chosenKind === "openai"
			? [
					"exec",
					"--skip-git-repo-check",
					"--dangerously-bypass-approvals-and-sandbox",
					"-c",
					`mcp_servers.ai_edita.command=${JSON.stringify(nodeCommand)}`,
					"-c",
					`mcp_servers.ai_edita.args=[${JSON.stringify(scriptPath)}]`,
					agentInstruction,
				]
			: [
					"-p",
					"--mcp-config",
					mcpConfigFile,
					"--dangerously-skip-permissions",
					agentInstruction,
				];

	const runId = randomUUID();
	const child = spawnSafe(chosenBin, args, {
		cwd: dataRoot(),
		env: childEnv,
		stdio: ["ignore", "pipe", "pipe"],
		windowsHide: true,
	});

	let stderrTail = "";
	child.stderr?.on("data", (chunk) => {
		stderrTail = (stderrTail + chunk.toString("utf8")).slice(-1500);
	});

	const runEntry = {
		runId,
		orgId,
		taskId: task.id,
		provider: chosenKind,
		startedAt: Date.now(),
		child,
		cancelled: false,
		exited: false,
		graceTimer: null,
	};
	activeRuns.set(runKey, runEntry);

	changeWorkspace((state) => {
		const target = state.tasks.find((item) => item.id === task.id);
		if (target && target.status === "editing") {
			target.engineRunId = runId;
			target.providerChoice = chosenKind;
			target.message =
				chosenKind === "openai"
					? "Agente OpenAI (Codex) conectado na VPS executando a edição…"
					: "Agente Claude conectado na VPS executando a edição…";
			target.updatedAt = new Date().toISOString();
		}
	});

	let tempCleaned = false;
	let settled = false;
	const cleanupTempDir = () => {
		if (tempCleaned) return;
		tempCleaned = true;
		try {
			fs.rmSync(tempDir, { recursive: true, force: true });
		} catch {
			// Ignore temp cleanup error.
		}
	};

	child.once("error", (err) => {
		runEntry.exited = true;
		if (runEntry.graceTimer) {
			clearTimeout(runEntry.graceTimer);
			runEntry.graceTimer = null;
		}
		if (activeRuns.get(runKey) === runEntry) {
			activeRuns.delete(runKey);
		}
		cleanupTempDir();
		if (settled || runEntry.cancelled) return;
		settled = true;
		const summary = `Falha ao iniciar CLI na VPS (${err.message}). Aguardando agente MCP externo.`;
		let shouldNotifyBlocked = false;
		let projectIdToNotify = "";
		runWithEstudioContext({ orgId }, () => {
			changeWorkspace((state) => {
				const target = state.tasks.find((item) => item.id === task.id);
				if (
					target &&
					target.status === "editing" &&
					target.engineRunId === runId
				) {
					target.message = summary;
					target.updatedAt = new Date().toISOString();
					projectIdToNotify = target.projectId || "";
					shouldNotifyBlocked = true;
				}
			});
		});
		if (shouldNotifyBlocked && (projectIdToNotify || task.projectId)) {
			void notifyBlockedEditRequest({
				origin,
				mcpToken,
				orgId,
				projectId: projectIdToNotify || task.projectId,
				summary,
			});
		}
	});

	child.once("exit", (code, signal) => {
		runEntry.exited = true;
		cleanupTempDir();
		if (settled || runEntry.cancelled) {
			if (activeRuns.get(runKey) === runEntry) {
				activeRuns.delete(runKey);
			}
			return;
		}
		settled = true;
		const finalizeIfStillEditing = () => {
			if (activeRuns.get(runKey) === runEntry) {
				activeRuns.delete(runKey);
			}
			runEntry.graceTimer = null;
			if (runEntry.cancelled) return;

			let shouldNotifyBlocked = false;
			let projectIdToNotify = task.projectId || "";
			const detail = stderrTail.trim()
				? ` Detalhe: ${stderrTail.trim().slice(-280)}`
				: "";
			const reasonLabel =
				code !== null && code !== undefined
					? `código ${code}`
					: `sinal ${signal || "desconhecido"}`;
			const summary =
				code === 0
					? `O agente encerrou sem confirmar finish_edit_request.${detail}`.trim()
					: `CLI na VPS encerrou (${reasonLabel}) antes de concluir a edição.${detail}`.trim();

			runWithEstudioContext({ orgId }, () => {
				changeWorkspace((state) => {
					const target = state.tasks.find((item) => item.id === task.id);
					if (!target || target.status !== "editing") return;
					if (target.engineRunId !== runId) return;
					if (
						code === 0 &&
						(target.stage === "rendering" || target.stage === "done")
					) {
						return;
					}
					target.message = summary;
					target.updatedAt = new Date().toISOString();
					projectIdToNotify = target.projectId || projectIdToNotify;
					shouldNotifyBlocked = true;
				});
			});

			if (shouldNotifyBlocked) {
				void notifyBlockedEditRequest({
					origin,
					mcpToken,
					orgId,
					projectId: projectIdToNotify,
					summary,
				});
			}
		};

		if (code === 0) {
			// Aguarda breve janela caso o navegador esteja gravando update_edit após finish_edit_request("done").
			const graceTimer = setTimeout(finalizeIfStillEditing, 1200);
			graceTimer.unref?.();
			runEntry.graceTimer = graceTimer;
		} else {
			finalizeIfStillEditing();
		}
	});

	return {
		dispatched: true,
		runId,
		provider: chosenKind,
	};
}
